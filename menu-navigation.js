(function () {
  "use strict";

  const backLink = document.querySelector(".site-header .back-link");
  if (!backLink) return;

  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.repeat ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    backLink.click();
  });
})();
