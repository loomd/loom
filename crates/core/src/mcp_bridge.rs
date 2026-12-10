use crate::orchestrator::orchestrator_tool_specs;
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Write};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpFraming {
    Ndjson,
    ContentLength,
}

pub fn orchestrator_mcp_tools_json() -> Vec<Value> {
    orchestrator_tool_specs()
        .into_iter()
        .map(|spec| {
            json!({
                "name": spec.name,
                "description": spec.description,
                "inputSchema": spec.parameters,
            })
        })
        .collect()
}

pub fn call_loopback_tool(
    endpoint: &str,
    project_id: &str,
    token: &str,
    name: &str,
    arguments: Value,
) -> Result<String, String> {
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(3700))
        .build()
        .map_err(|e| format!("Failed to construct MCP HTTP bridge client: {e}"))?;

    let resp = client
        .post(endpoint)
        .header("Authorization", format!("Bearer {token}"))
        .json(&json!({
            "project_id": project_id,
            "name": name,
            "arguments": arguments,
        }))
        .send()
        .map_err(|e| format!("Failed to reach Loom orchestrator bridge: {e}"))?;

    let status = resp.status();
    let val: Value = resp
        .json()
        .map_err(|e| format!("Invalid JSON response from Loom bridge ({status}): {e}"))?;

    if !status.is_success() {
        let err = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown bridge error");
        return Err(err.to_string());
    }

    Ok(val
        .get("result")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

pub fn handle_mcp_request_with<F>(req: &Value, invoke_tool: F) -> Option<Value>
where
    F: FnOnce(&str, Value) -> Result<String, String>,
{
    let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let id = req.get("id").cloned();

    // JSON-RPC notifications have no id and expect no reply.
    let req_id = id?;

    let response = match method {
        "initialize" => {
            let requested_version = req
                .pointer("/params/protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2024-11-05");
            json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": requested_version,
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": "loom-orchestrator",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            })
        }
        "ping" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {}
        }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "tools": orchestrator_mcp_tools_json()
            }
        }),
        "tools/call" => {
            let name = req
                .pointer("/params/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = req
                .pointer("/params/arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match invoke_tool(name, args) {
                Ok(text) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": text
                        }],
                        "isError": false
                    }
                }),
                Err(err) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": format!("Error: {err}")
                        }],
                        "isError": true
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        }),
    };

    Some(response)
}

fn read_next_mcp_message<R: BufRead>(reader: &mut R) -> io::Result<Option<(McpFraming, Value)>> {
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // Standard NDJSON framing (MCP 2024-11-05+)
        if trimmed.starts_with('{') {
            let val = serde_json::from_str::<Value>(trimmed)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            return Ok(Some((McpFraming::Ndjson, val)));
        }

        // Fallback Content-Length framing
        let lower = trimmed.to_ascii_lowercase();
        if let Some(len_str) = lower.strip_prefix("content-length:") {
            let content_len: usize = len_str
                .trim()
                .parse()
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            loop {
                let mut hdr = String::new();
                let hn = reader.read_line(&mut hdr)?;
                if hn == 0 || hdr.trim().is_empty() {
                    break;
                }
            }
            let mut buf = vec![0u8; content_len];
            reader.read_exact(&mut buf)?;
            let val = serde_json::from_slice::<Value>(&buf)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
            return Ok(Some((McpFraming::ContentLength, val)));
        }
    }
}

fn write_mcp_message<W: Write>(writer: &mut W, framing: McpFraming, msg: &Value) -> io::Result<()> {
    let payload = serde_json::to_string(msg)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    match framing {
        McpFraming::Ndjson => {
            writer.write_all(payload.as_bytes())?;
            writer.write_all(b"\n")?;
        }
        McpFraming::ContentLength => {
            let header = format!("Content-Length: {}\r\n\r\n", payload.len());
            writer.write_all(header.as_bytes())?;
            writer.write_all(payload.as_bytes())?;
        }
    }
    writer.flush()
}

pub fn run_stdio_mcp_bridge(endpoint: &str, project_id: &str, token: &str) -> Result<(), String> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();

    loop {
        let next = read_next_mcp_message(&mut reader)
            .map_err(|e| format!("MCP stdin read error: {e}"))?;
        let Some((framing, req)) = next else {
            break;
        };

        if let Some(resp) = handle_mcp_request_with(&req, |name, args| {
            call_loopback_tool(endpoint, project_id, token, name, args)
        }) {
            write_mcp_message(&mut writer, framing, &resp)
                .map_err(|e| format!("MCP stdout write error: {e}"))?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mcp_initialize_list_and_call() {
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2024-11-05" }
        });
        let init_resp = handle_mcp_request_with(&init_req, |_, _| Ok(String::new())).unwrap();
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "loom-orchestrator");

        let notif = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
            "params": {}
        });
        assert!(handle_mcp_request_with(&notif, |_, _| Ok(String::new())).is_none());

        let list_req = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        });
        let list_resp = handle_mcp_request_with(&list_req, |_, _| Ok(String::new())).unwrap();
        let tools = list_resp["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 5);
        assert!(tools.iter().any(|t| t["name"] == "dispatch_agent"));

        let call_req = json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "list_registered_agents",
                "arguments": {}
            }
        });
        let call_resp = handle_mcp_request_with(&call_req, |name, _args| {
            assert_eq!(name, "list_registered_agents");
            Ok("{\"templates\":[]}".to_string())
        })
        .unwrap();
        assert_eq!(call_resp["result"]["isError"], false);
        assert_eq!(call_resp["result"]["content"][0]["text"], "{\"templates\":[]}");
    }

    #[test]
    fn test_read_write_both_mcp_framings() {
        let ndjson_input = b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n";
        let mut r1 = BufReader::new(&ndjson_input[..]);
        let (f1, v1) = read_next_mcp_message(&mut r1).unwrap().unwrap();
        assert_eq!(f1, McpFraming::Ndjson);
        assert_eq!(v1["method"], "ping");

        let body = r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#;
        let framed_input = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut r2 = BufReader::new(framed_input.as_bytes());
        let (f2, v2) = read_next_mcp_message(&mut r2).unwrap().unwrap();
        assert_eq!(f2, McpFraming::ContentLength);
        assert_eq!(v2["method"], "tools/list");

        let mut out = Vec::new();
        write_mcp_message(&mut out, McpFraming::Ndjson, &json!({"ok": true})).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), "{\"ok\":true}\n");
    }
}
