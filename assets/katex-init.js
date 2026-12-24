/* KaTeX rendering for pymdownx.arithmatex (generic mode). Works with Material's instant navigation. */
(function () {
  function render() {
    if (typeof renderMathInElement === "undefined") return;
    renderMathInElement(document.body, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "\\[", right: "\\]", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\(", right: "\\)", display: false }
      ]
    });
  }
  if (typeof document$ !== "undefined") { document$.subscribe(render); }
  else { window.addEventListener("load", render); }
})();
