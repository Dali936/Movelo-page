"use strict";

// A figure can start as a still and later receive a video via data-video in index.html.
for (const figure of document.querySelectorAll("figure[data-video]")) {
  const source = figure.dataset.video.trim();
  if (!source) continue;

  const posterLink = figure.querySelector(".media-surface");
  const poster = posterLink.querySelector("img");
  const state = figure.querySelector("[data-media-state]");
  const video = document.createElement("video");
  video.controls = true;
  video.playsInline = true;
  video.preload = "none";
  video.poster = poster.src;
  video.setAttribute("aria-label", poster.alt);
  video.addEventListener("error", () => {
    video.replaceWith(posterLink);
    state.textContent = "Video unavailable · still preview";
  }, { once: true });
  video.src = source;
  state.textContent = "Video";
  posterLink.replaceWith(video);
}

for (const tabList of document.querySelectorAll(".gallery-tabs")) {
  const tabs = Array.from(tabList.querySelectorAll('[role="tab"]'));

  function showTab(selected) {
    for (const tab of tabs) {
      const active = tab === selected;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.hidden = !active;
      if (!active) panel.querySelector("video")?.pause();
    }
  }

  for (const [index, tab] of tabs.entries()) {
    const panel = document.getElementById(tab.getAttribute("aria-controls"));
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    tab.addEventListener("click", () => showTab(tab));
    tab.addEventListener("keydown", event => {
      const targets = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1
      };
      if (!Object.hasOwn(targets, event.key)) return;
      event.preventDefault();
      const next = tabs[targets[event.key]];
      showTab(next);
      next.focus();
    });
  }

  function showLinkedPanel() {
    const fragment = location.hash.slice(1);
    const tab = tabs.find(item => item.getAttribute("aria-controls") === fragment || item.id === fragment);
    if (!tab) return;
    showTab(tab);
    tabList.closest(".demo-group").scrollIntoView({ block: "start", behavior: "instant" });
  }
  showTab(tabs[0]);
  tabList.hidden = false;
  showLinkedPanel();
  window.addEventListener("hashchange", showLinkedPanel);
}

const dialog = document.getElementById("figure-dialog");
if (typeof dialog.showModal === "function") {
  const enlarged = dialog.querySelector("img");
  const dialogTitle = document.getElementById("figure-dialog-title");
  const originalLink = document.getElementById("original-image");
  let opener;
  document.addEventListener("click", event => {
    const link = event.target.closest("a[data-enlarge]");
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const figure = link.closest("figure");
    event.preventDefault();
    enlarged.src = link.href;
    enlarged.alt = figure.querySelector("img")?.alt ?? figure.querySelector("video").getAttribute("aria-label");
    dialogTitle.textContent = figure.querySelector("figcaption strong").textContent.replace(/\.$/, "");
    originalLink.href = link.href;
    opener = link;
    dialog.showModal();
  });
  dialog.querySelector(".close-dialog").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
      opener?.focus({ preventScroll: true });
    }
  });
}

const copyButton = document.getElementById("copy-citation");
const citation = document.getElementById("citation");
const copyStatus = document.getElementById("copy-status");
copyButton.hidden = false;
copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(citation.textContent);
    copyStatus.textContent = "Citation copied.";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(citation);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (document.execCommand("copy")) {
      selection.removeAllRanges();
      copyStatus.textContent = "Citation copied.";
    } else {
      copyStatus.textContent = "Citation selected. Use your browser’s Copy command.";
    }
  }
});
