import { useState, useEffect, useCallback, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useI18n } from "../I18nContext";
import {
	getTheme,
	setTheme,
	getWindowMaterial,
	setWindowMaterial as apiSetWindowMaterial,
	getWindowOpacity,
	setWindowOpacity as apiSetWindowOpacity,
	type WindowMaterial,
	getProjectColumnAlign,
	setProjectColumnAlign,
	getFontFamily,
	getFontSize,
	getTerminalFontSize,
	getTerminalFontFamily,
	getTerminalCjkFontFamily,
	setFontFamily as apiFontFamily,
	setFontSize as apiFontSize,
	setTerminalFontSize as apiTerminalFontSize,
	setTerminalFontFamily as apiTerminalFontFamily,
	setTerminalCjkFontFamily as apiTerminalCjkFontFamily,
} from "../api";
import { composeTerminalFontFamily } from "../utils";

function applyFontToDocument(family: string, size: string) {
	document.documentElement.style.setProperty(
		"--font-family",
		family === "System Default"
			? '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
			: `'${family}', 'Plus Jakarta Sans', sans-serif`,
	);
	document.documentElement.style.setProperty("--font-size-base", size);
	const sizeNum = parseFloat(size);
	if (!isNaN(sizeNum)) {
		document.documentElement.style.fontSize = size;
	}
}

function applyAppearanceToBody(theme: "day" | "gray", material: WindowMaterial, opacity: number) {
	const body = document.body;
	body.classList.remove("theme-day", "theme-gray");
	body.classList.add(`theme-${theme}`);
	const isFrosted = material !== "off";
	body.classList.toggle("material-frosted", isFrosted);
	body.dataset.material = material;
	const clamped = Math.min(100, Math.max(30, opacity));
	document.documentElement.style.setProperty("--glass-opacity", (clamped / 100).toFixed(2));
	window.dispatchEvent(new CustomEvent("loom-material-changed", { detail: { material, opacity: clamped } }));
}

export function useTheme(toast: { error: (msg: string) => void }) {
	const { t } = useI18n();
	const tRef = useRef(t);
	useEffect(() => {
		tRef.current = t;
	}, [t]);
	const [theme, setThemeState] = useState<"day" | "gray">("gray");
	const [windowMaterial, setWindowMaterialState] = useState<WindowMaterial>("acrylic");
	const [windowOpacity, setWindowOpacityState] = useState<number>(60);
	const themeRef = useRef<"day" | "gray">("gray");
	const materialRef = useRef<WindowMaterial>("off");
	const opacityRef = useRef<number>(60);
	const opacityDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [fontFamily, setFontFamilyState] = useState("HarmonyOS Sans SC");
	const [fontSize, setFontSizeState] = useState("16px");
	const [terminalFontSize, setTerminalFontSizeState] = useState("15px");
	const [terminalFontFamily, setTerminalFontFamilyState] = useState('Consolas, "Courier New", monospace');
	const [terminalCjkFontFamily, setTerminalCjkFontFamilyState] = useState("Sarasa Term SC");
	const [projectColumnAlign, setProjectColumnAlignState] = useState("top");

	const fontSizeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const termFontSizeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (fontSizeDebounceRef.current) clearTimeout(fontSizeDebounceRef.current);
			if (termFontSizeDebounceRef.current) clearTimeout(termFontSizeDebounceRef.current);
			if (opacityDebounceRef.current) clearTimeout(opacityDebounceRef.current);
		};
	}, []);

	useEffect(() => {
		getTheme()
			.then((t) => {
				const resolved: "day" | "gray" = t === "day" || t === "gray" ? t : "gray";
				themeRef.current = resolved;
				setThemeState(resolved);
				applyAppearanceToBody(resolved, materialRef.current, opacityRef.current);
			})
			.catch((err) => {
				console.error("Failed to load theme:", err);
				toast.error(tRef.current("theme.toast.loadFailed"));
			});

		getWindowMaterial()
			.then((m) => {
				const resolved: WindowMaterial = m === "acrylic" ? "acrylic" : "off";
				materialRef.current = resolved;
				setWindowMaterialState(resolved);
				applyAppearanceToBody(themeRef.current, resolved, opacityRef.current);
			})
			.catch(() => {
				applyAppearanceToBody(themeRef.current, materialRef.current, opacityRef.current);
			});

		getWindowOpacity()
			.then((o) => {
				const clamped = typeof o === "number" && !isNaN(o) ? Math.min(100, Math.max(30, Math.round(o))) : 60;
				opacityRef.current = clamped;
				setWindowOpacityState(clamped);
				applyAppearanceToBody(themeRef.current, materialRef.current, clamped);
			})
			.catch(() => {});

		let disposed = false;
		const unlisteners: Array<() => void> = [];
		Promise.resolve(
			listen<string>("window-material-changed", (event) => {
				if (disposed) return;
				const m = event.payload;
				const resolved: WindowMaterial = m === "acrylic" ? "acrylic" : "off";
				materialRef.current = resolved;
				setWindowMaterialState(resolved);
				applyAppearanceToBody(themeRef.current, resolved, opacityRef.current);
			}),
		)
			.then((un) => {
				if (disposed) un();
				else unlisteners.push(un);
			})
			.catch(() => {});

		Promise.resolve(
			listen<number>("window-opacity-changed", (event) => {
				if (disposed) return;
				const o = event.payload;
				const clamped = typeof o === "number" && !isNaN(o) ? Math.min(100, Math.max(30, Math.round(o))) : 60;
				opacityRef.current = clamped;
				setWindowOpacityState(clamped);
				applyAppearanceToBody(themeRef.current, materialRef.current, clamped);
			}),
		)
			.then((un) => {
				if (disposed) un();
				else unlisteners.push(un);
			})
			.catch(() => {});

		return () => {
			disposed = true;
			for (const un of unlisteners) un();
		};
	}, [toast]);

	useEffect(() => {

		Promise.all([
			getFontFamily(),
			getFontSize(),
			getTerminalFontSize().catch(() => "15px"),
			getTerminalFontFamily().catch(() => 'Consolas, "Courier New", monospace'),
			getTerminalCjkFontFamily().catch(() => "Sarasa Term SC"),
		])
			.then(([family, size, termSize, termFamily, termCjkFamily]) => {
				setFontFamilyState(family);
				setFontSizeState(size);
				setTerminalFontSizeState(termSize || "15px");
				setTerminalFontFamilyState(termFamily || 'Consolas, "Courier New", monospace');
				setTerminalCjkFontFamilyState(termCjkFamily || "Sarasa Term SC");
				applyFontToDocument(family, size);
			})
			.catch((err) => {
				console.error("Failed to load font settings:", err);
				toast.error(tRef.current("theme.toast.fontLoadFailed"));
			});

		getProjectColumnAlign()
			.then((align) => {
				if (align === "top" || align === "center") {
					setProjectColumnAlignState(align);
				}
			})
			.catch((err) => {
				console.error("Failed to load column align:", err);
				toast.error(tRef.current("theme.toast.alignLoadFailed"));
			});
	}, [toast]);

	const handleThemeChange = useCallback(async (newTheme: "day" | "gray") => {
		themeRef.current = newTheme;
		setThemeState(newTheme);
		applyAppearanceToBody(newTheme, materialRef.current, opacityRef.current);
		try {
			await setTheme(newTheme);
		} catch (err) {
			console.error("Failed to persist theme preference", err);
		}
	}, []);

	const handleWindowMaterialChange = useCallback(async (newMaterial: WindowMaterial) => {
		materialRef.current = newMaterial;
		setWindowMaterialState(newMaterial);
		applyAppearanceToBody(themeRef.current, newMaterial, opacityRef.current);
		try {
			await apiSetWindowMaterial(newMaterial);
		} catch (err) {
			console.error("Failed to persist window material preference", err);
			throw err;
		}
	}, []);

	const handleWindowOpacityChange = useCallback((newOpacity: number) => {
		const clamped = Math.min(100, Math.max(30, Math.round(newOpacity)));
		opacityRef.current = clamped;
		setWindowOpacityState(clamped);
		applyAppearanceToBody(themeRef.current, materialRef.current, clamped);
		if (opacityDebounceRef.current) clearTimeout(opacityDebounceRef.current);
		opacityDebounceRef.current = setTimeout(async () => {
			try {
				await apiSetWindowOpacity(clamped);
			} catch (err) {
				console.error("Failed to persist window opacity preference", err);
			}
		}, 120);
	}, []);

	const handleFontFamilyChange = useCallback(async (family: string) => {
		setFontFamilyState(family);
		applyFontToDocument(family, fontSize);
		try {
			await apiFontFamily(family);
		} catch (err) {
			console.error("Failed to persist font family", err);
		}
	}, [fontSize]);

	const handleFontSizeChange = useCallback((size: string) => {
		const normalizedSize = size.endsWith("px") ? size : `${size}px`;
		setFontSizeState(normalizedSize);
		applyFontToDocument(fontFamily, normalizedSize);
		if (fontSizeDebounceRef.current) clearTimeout(fontSizeDebounceRef.current);
		fontSizeDebounceRef.current = setTimeout(async () => {
			try {
				await apiFontSize(normalizedSize);
			} catch (err) {
				console.error("Failed to persist font size", err);
			}
		}, 300);
	}, [fontFamily]);

	const handleTerminalFontSizeChange = useCallback((termSize: string) => {
		const normalizedTermSize = termSize.endsWith("px") ? termSize : `${termSize}px`;
		setTerminalFontSizeState(normalizedTermSize);
		if (termFontSizeDebounceRef.current) clearTimeout(termFontSizeDebounceRef.current);
		termFontSizeDebounceRef.current = setTimeout(async () => {
			try {
				await apiTerminalFontSize(normalizedTermSize);
			} catch (err) {
				console.error("Failed to persist terminal font size", err);
			}
		}, 300);
	}, []);

	const handleTerminalFontFamilyChange = useCallback(async (family: string) => {
		setTerminalFontFamilyState(family);
		try {
			await apiTerminalFontFamily(family);
		} catch (err) {
			console.error("Failed to persist terminal font family", err);
		}
	}, []);

	const handleTerminalCjkFontFamilyChange = useCallback(async (cjkFamily: string) => {
		setTerminalCjkFontFamilyState(cjkFamily);
		try {
			await apiTerminalCjkFontFamily(cjkFamily);
		} catch (err) {
			console.error("Failed to persist terminal CJK font family", err);
		}
	}, []);

	const handleProjectColumnAlignChange = useCallback(async (align: string) => {
		setProjectColumnAlignState(align);
		try {
			await setProjectColumnAlign(align);
		} catch (err) {
			console.error("Failed to persist project column align", err);
		}
	}, []);

	const effectiveTerminalFontFamily = composeTerminalFontFamily(
		terminalFontFamily,
		terminalCjkFontFamily
	);

	return {
		theme,
		windowMaterial,
		windowOpacity,
		fontFamily,
		fontSize,
		terminalFontSize,
		terminalFontFamily,
		terminalCjkFontFamily,
		effectiveTerminalFontFamily,
		projectColumnAlign,
		handleThemeChange,
		handleWindowMaterialChange,
		handleWindowOpacityChange,
		handleFontFamilyChange,
		handleFontSizeChange,
		handleTerminalFontSizeChange,
		handleTerminalFontFamilyChange,
		handleTerminalCjkFontFamilyChange,
		handleProjectColumnAlignChange,
	};
}
