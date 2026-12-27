// Run explicitly with the pinned Playwright Chromium when the source changes.
// A maskable icon needs an opaque square background. Scale only the foreground
// into the central safe circle (radius 40% of the shortest dimension).
// https://www.w3.org/TR/appmanifest/#icon-masks
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const source = await readFile(new URL("../assets/icon-source.svg", import.meta.url), "utf8");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const data = await page.evaluate(async (text) => {
    const svg = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    const background = svg.firstElementChild;
    if (svg.getAttribute("viewBox") !== "0 0 512 512" || background?.localName !== "rect" ||
        background.getAttribute("fill") !== "#fffdf8") {
      throw new Error("Review the new QRWarden artwork before rendering a maskable icon");
    }
    background.removeAttribute("rx");
    const group = document.createElementNS(svg.namespaceURI, "g");
    group.setAttribute("transform", "translate(256 256) scale(.8) translate(-256 -256)");
    while (background.nextElementSibling) group.append(background.nextElementSibling);
    svg.append(group);
    svg.setAttribute("width", "512");
    svg.setAttribute("height", "512");
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    canvas.getContext("2d").drawImage(img, 0, 0);
    return canvas.toDataURL().split(",")[1];
  }, source);
  await writeFile(new URL("../public/icons/maskable-512.png", import.meta.url), Buffer.from(data, "base64"));
} finally {
  await browser.close();
}
