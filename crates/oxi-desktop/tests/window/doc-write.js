// First half of the "survives quitting" check: write a document, let it save itself, quit.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
location.hash = "#/t/doc-editor";
for (let i = 0; i < 100 && !document.querySelector(".ed-doc-back"); i++) await wait(100);
await wait(500);
const dt = new DataTransfer();
dt.items.add(new File(["# Kept notes\n\nWritten before quitting.\n"], "kept.md", { type: "text/markdown" }));
for (const type of ["dragenter", "dragover", "drop"]) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
for (let i = 0; i < 100 && !document.querySelector(".ed-doc-content h1"); i++) await wait(100);
await wait(3000);
return document.querySelector(".ed-doc-content h1").textContent;
