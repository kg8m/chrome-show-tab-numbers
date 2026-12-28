// Configurable favicon badge styles.
export const FAVICON_STYLES = {
  "blue-circle": {
    label: "Blue circle",
    bgColor: "#2563eb",
    borderColor: "#0f172a",
    textColor: "#ffffff",
    radius: 23,
    borderWidth: 2.5,
    font: "900 38px system-ui, -apple-system, sans-serif",
    fallbackRadius: 29,
    fallbackFont: "900 48px system-ui, -apple-system, sans-serif",
  },
};

export const DEFAULT_FAVICON_STYLE = "blue-circle";

export function getFaviconStyle(styleKey) {
  const key = Object.hasOwn(FAVICON_STYLES, styleKey)
    ? styleKey
    : DEFAULT_FAVICON_STYLE;
  return { key, ...FAVICON_STYLES[key] };
}
