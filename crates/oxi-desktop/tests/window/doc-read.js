// Second half: after a restart the document is back.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
location.hash = "#/t/doc-editor";
for (let i = 0; i < 100 && !document.querySelector(".ed-doc-content h1"); i++) await wait(100);
const text = document.querySelector(".ed-doc-content")?.innerText || "";
if (!/Kept notes/.test(text) || !/Written before quitting/.test(text)) throw new Error("the document is gone: " + document.querySelector(".ed-doc")?.innerText.slice(0, 300));
return text;
