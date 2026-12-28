import { DEFAULT_FAVICON_STYLE, FAVICON_STYLES } from "./favicon-style.js";
import {
  DEFAULT_NUMBER_FORMAT,
  NUMBER_FORMATS,
  formatNumber,
} from "./number-format.js";

const storage = {
  get: async (key) => (await chrome.storage.sync.get([key]))[key],
  set: async (config) => await chrome.storage.sync.set(config),
};

const DEFAULT_DISPLAY_MODE = "title";

const NUMBER_FORMAT_LABELS = {
  plain: "Plain",
  keycap: "Keycap emojis",
  circled: "Circled digits",
  negativeCircled: "Negative circled digits",
  doubleStruck: "Double-struck digits",
  romanUpper: "Roman numerals (uppercase)",
  romanLower: "Roman numerals (lowercase)",
  circledIdeograph: "Circled ideographs",
};

// Show examples like `① ② … ⑨ 10. 11. …` to illustrate that numbers between 2 and 9 are omitted and that 10 or more
// are formatted in the same way as the plain format. `null` represents omitted numbers.
const NUMBER_FORMAT_EXAMPLE_NUMBERS = [1, 2, null, 9, 10, 11, null];

document.addEventListener("DOMContentLoaded", async () => {
  appendNumberFormatFields();
  appendFaviconStyleFields();

  await restore();
  syncUi();

  findRelativeNumberToggler().addEventListener("change", save);
  findRelativeNumberToggler().addEventListener("change", syncUi);
  findRelativeNumberSignToggler().addEventListener("change", save);

  for (const radio of findDisplayModeRadios()) {
    radio.addEventListener("change", saveDisplayMode);
    radio.addEventListener("change", syncUi);
  }

  for (const radio of findNumberFormatRadios()) {
    radio.addEventListener("change", saveNumberFormat);
  }

  for (const radio of findFaviconStyleRadios()) {
    radio.addEventListener("change", saveFaviconStyle);
  }
});

function appendNumberFormatFields() {
  const container = findNumberFormatFieldsContainer();

  for (const format of Object.keys(NUMBER_FORMATS)) {
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "number-format";
    radio.value = format;

    const examples = NUMBER_FORMAT_EXAMPLE_NUMBERS.map((number) =>
      number === null ? "…" : formatNumber(number, { format }),
    ).join(" ");

    const nameElement = document.createElement("span");
    nameElement.textContent = NUMBER_FORMAT_LABELS[format];

    const examplesElement = document.createElement("span");
    examplesElement.textContent = examples;

    const label = document.createElement("label");
    label.append(radio, nameElement, examplesElement);

    container.append(label);
  }
}

function appendFaviconStyleFields() {
  const container = findFaviconStyleFieldsContainer();

  for (const [key, style] of Object.entries(FAVICON_STYLES)) {
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "favicon-style";
    radio.value = key;

    const nameElement = document.createElement("span");
    nameElement.textContent = style.label;

    const preview = createFaviconStylePreview(style);

    const label = document.createElement("label");
    label.append(radio, nameElement, preview);

    container.append(label);
  }
}

function createFaviconStylePreview(style) {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  canvas.style.width = "20px";
  canvas.style.height = "20px";

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return canvas;
  }

  // Draw a subtle square placeholder to represent the underlying site icon.
  ctx.fillStyle = "#cbd5e1";
  ctx.fillRect(2, 2, size - 4, size - 4);

  const margin = style.radius + Math.ceil(style.borderWidth / 2);
  const cx = size - margin;
  const cy = size - margin;

  ctx.beginPath();
  ctx.arc(cx, cy, style.radius, 0, Math.PI * 2);
  ctx.fillStyle = style.bgColor;
  ctx.fill();
  if (style.borderWidth > 0) {
    ctx.lineWidth = style.borderWidth;
    ctx.strokeStyle = style.borderColor;
    ctx.stroke();
  }

  ctx.fillStyle = style.textColor;
  ctx.font = style.font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("1", cx, cy + 2);

  return canvas;
}

async function restore() {
  const displayMode = await storage.get("displayMode");
  const displayModeRadios = findDisplayModeRadios();
  const displayModeRadio =
    displayModeRadios.find((radio) => radio.value === displayMode) ??
    displayModeRadios.find((radio) => radio.value === DEFAULT_DISPLAY_MODE);
  displayModeRadio.checked = true;

  const useRelativeNumber = await storage.get("useRelativeNumber");
  findRelativeNumberToggler().checked = useRelativeNumber ?? false;

  const useRelativeNumberSign = await storage.get("useRelativeNumberSign");
  findRelativeNumberSignToggler().checked = useRelativeNumberSign ?? false;

  const numberFormat = await storage.get("numberFormat");
  const radios = findNumberFormatRadios();
  const radio =
    radios.find((radio) => radio.value === numberFormat) ??
    radios.find((radio) => radio.value === DEFAULT_NUMBER_FORMAT);
  radio.checked = true;

  const faviconStyle = await storage.get("faviconStyle");
  const styleRadios = findFaviconStyleRadios();
  const styleRadio =
    styleRadios.find((radio) => radio.value === faviconStyle) ??
    styleRadios.find((radio) => radio.value === DEFAULT_FAVICON_STYLE);
  styleRadio.checked = true;
}

async function save(event) {
  if (event.target.id === "relative-number-toggler") {
    const useRelativeNumber = findRelativeNumberToggler().checked;
    await storage.set({ useRelativeNumber });
  }

  if (event.target.id === "relative-number-sign-toggler") {
    const useRelativeNumberSign = findRelativeNumberSignToggler().checked;
    await storage.set({ useRelativeNumberSign });
  }
}

async function saveDisplayMode(event) {
  await storage.set({ displayMode: event.target.value });
}

async function saveNumberFormat(event) {
  await storage.set({ numberFormat: event.target.value });
}

async function saveFaviconStyle(event) {
  await storage.set({ faviconStyle: event.target.value });
}

function syncUi() {
  const displayMode =
    findDisplayModeRadios().find((radio) => radio.checked)?.value ??
    DEFAULT_DISPLAY_MODE;
  const titleEnabled = displayMode !== "favicon";
  const faviconEnabled = displayMode !== "title";

  const relativeNumberToggler = findRelativeNumberToggler();
  const relativeNumberSignToggler = findRelativeNumberSignToggler();
  const numberFormatContainer = findNumberFormatFieldsContainer();
  const faviconStyleContainer = findFaviconStyleFieldsContainer();

  relativeNumberToggler.disabled = !titleEnabled;
  relativeNumberToggler.closest("label").ariaDisabled = !titleEnabled;

  const signEnabled = titleEnabled && relativeNumberToggler.checked;
  relativeNumberSignToggler.disabled = !signEnabled;
  relativeNumberSignToggler.closest("label").ariaDisabled = !signEnabled;

  numberFormatContainer.disabled = !titleEnabled;
  numberFormatContainer.ariaDisabled = !titleEnabled;

  faviconStyleContainer.disabled = !faviconEnabled;
  faviconStyleContainer.ariaDisabled = !faviconEnabled;
}

function findDisplayModeRadios() {
  return [...document.querySelectorAll('input[name="display-mode"]')];
}

function findFaviconStyleFieldsContainer() {
  return document.querySelector("#favicon-style-fields");
}

function findFaviconStyleRadios() {
  return [...document.querySelectorAll('input[name="favicon-style"]')];
}

function findRelativeNumberToggler() {
  return document.querySelector("#relative-number-toggler");
}

function findRelativeNumberSignToggler() {
  return document.querySelector("#relative-number-sign-toggler");
}

function findNumberFormatFieldsContainer() {
  return document.querySelector("#number-format-fields");
}

function findNumberFormatRadios() {
  return [...document.querySelectorAll('input[name="number-format"]')];
}
