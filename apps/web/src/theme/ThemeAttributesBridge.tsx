import { useTheme } from "@madronis/themes";
import { useLayoutEffect } from "react";

export function ThemeAttributesBridge(): null {
  const { resolvedTheme, accent, contrast, density } = useTheme();

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.uxTheme = resolvedTheme;
    root.dataset.theme = resolvedTheme;
    root.dataset.uxAccent = accent;
    root.dataset.uxContrast = contrast;
    root.dataset.uxDensity = density;
    root.style.colorScheme = resolvedTheme;
  }, [accent, contrast, density, resolvedTheme]);

  return null;
}
