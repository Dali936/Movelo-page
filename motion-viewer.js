const reconstructionVersion = new URL(import.meta.url).search;
const section = document.querySelector("#interactive-4d");
const canvas = section.querySelector("canvas");
const poster = section.querySelector(".motion-poster");
const input = section.querySelector(".motion-input");
const video = input.querySelector("video");
const play = section.querySelector(".motion-play");
const slider = section.querySelector(".motion-scrub");
const readout = section.querySelector(".motion-readout");
const follow = section.querySelector("[data-follow]");
const cloud = section.querySelector("[data-cloud]");
const reset = section.querySelector(".motion-reset");
const message = section.querySelector("[data-view-status]");
const missingBody = section.querySelector("[data-missing-body]");
const retry = message.querySelector("button");
const choices = Array.from(section.querySelectorAll("[data-sequence]"));

const clips = {
  courtyard: { frames: 660, shape: "portrait", alt: "A seated person reconstructed beside a courtyard bench" },
  drone: { frames: 664, shape: "landscape", alt: "A person walking on a marked sports field reconstructed from drone footage" }
};
const entryURL = new URL(location.href);
if (entryURL.searchParams.get("sequence") === "rehab") {
  entryURL.searchParams.set("sequence", "drone");
  history.replaceState(null, "", entryURL);
}
const requested = entryURL.searchParams.get("sequence");
let selected = Object.hasOwn(clips, requested) ? requested : "courtyard";
let scene, clip, request, inputURL, frame = 0, animation = null;

function status(text, canRetry = false) {
  message.querySelector("[role=status]").textContent = text;
  retry.hidden = !canRetry;
  message.hidden = !text;
  if (text) missingBody.hidden = true;
}

function enableControls(ready) {
  for (const control of [play, slider, follow, cloud, reset]) control.disabled = !ready;
}

function selectAppearance(name) {
  const choice = clips[name];
  for (const button of choices) button.setAttribute("aria-pressed", String(button.dataset.sequence === name));
  poster.src = `assets/4d/${name}/preview.webp${reconstructionVersion}`;
  poster.alt = choice.alt;
  input.dataset.shape = choice.shape;
  video.poster = `assets/4d/${name}/input.webp`;
  slider.max = String(choice.frames - 1);
  slider.value = "0";
  readout.value = `1 / ${choice.frames}`;
}

function showFrame(index) {
  if (!clip) return;
  scene.setFrame(index);
  frame = index;
  slider.value = String(index);
  readout.value = `${index + 1} / ${clip.times.length}`;
  const hasBody = clip.meta.bodyCounts[index] > 0;
  missingBody.hidden = hasBody || !message.hidden;
  const timeLabel = `Frame ${index + 1} of ${clip.times.length}, ${clip.times[index].toFixed(2)} seconds`;
  slider.setAttribute("aria-valuetext", hasBody ? timeLabel : `${timeLabel}. ${missingBody.textContent}`);
}

function frameAt(time) {
  let lo = 0, hi = clip.times.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (clip.times[mid] <= time + .00001) lo = mid;
    else hi = mid;
  }
  return lo;
}

function stopClock() {
  if (animation === null) return;
  if ("cancelVideoFrameCallback" in video) video.cancelVideoFrameCallback(animation);
  else cancelAnimationFrame(animation);
  animation = null;
}

function startClock() {
  stopClock();
  const tick = (_, presented) => {
    animation = null;
    if (!clip || video.paused || video.ended) return;
    const index = frameAt(presented?.mediaTime ?? video.currentTime);
    if (index !== frame) showFrame(index);
    schedule();
  };
  const schedule = () => {
    animation = "requestVideoFrameCallback" in video ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
  };
  schedule();
}

function seek(index) {
  video.pause();
  showFrame(index);
  const end = clip.times[index + 1] ?? clip.meta.duration;
  // Seek inside the presentation interval rather than onto a rounding boundary.
  video.currentTime = (clip.times[index] + end) / 2;
}

async function referenceVideo(name, signal) {
  const response = await fetch(`assets/4d/${name}/input.mp4`, { signal });
  if (!response.ok) throw new Error("The synchronized video could not load");
  const bytes = await response.blob();
  if (signal.aborted) throw signal.reason;
  // A local blob makes every frame seekable, including on static hosts without byte-range support.
  inputURL = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
  await new Promise((resolve, reject) => {
    const listeners = new AbortController();
    const finish = error => {
      listeners.abort();
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    video.addEventListener("loadeddata", () => finish(), { signal: listeners.signal });
    video.addEventListener("error", () => finish(new Error("The input video could not decode")), { signal: listeners.signal });
    video.preload = "auto";
    video.src = inputURL;
  });
}

async function selectClip(name, updateURL = false) {
  selected = name;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  stopClock();
  video.pause();
  video.removeAttribute("src");
  video.load();
  if (inputURL) { URL.revokeObjectURL(inputURL); inputURL = null; }
  clip = null;
  frame = 0;
  scene?.clear();
  play.textContent = "Play";
  enableControls(false);
  selectAppearance(name);
  canvas.hidden = true;
  poster.hidden = false;
  status("Loading 3D view…");
  if (updateURL) {
    const url = new URL(location.href);
    if (name === "courtyard") url.searchParams.delete("sequence");
    else url.searchParams.set("sequence", name);
    url.hash = "interactive-4d";
    history.replaceState(null, "", url);
  }
  try {
    const { MotionScene, loadClip } = await import(`./motion-scene.js${reconstructionVersion}`);
    if (controller.signal.aborted) return;
    scene ??= new MotionScene(canvas);
    const [data] = await Promise.all([
      loadClip(name, controller.signal), referenceVideo(name, controller.signal)
    ]);
    if (controller.signal.aborted) return;
    canvas.hidden = false;
    scene.setClip(data, follow.checked, cloud.checked);
    clip = data;
    status("");
    showFrame(0);
    poster.hidden = true;
    enableControls(true);
  } catch (error) {
    if (controller.signal.aborted) return;
    console.error("4D viewer", error);
    canvas.hidden = true;
    poster.hidden = false;
    status("The 3D view could not load. Check your connection and WebGL support.", true);
  }
}

for (const choice of choices) choice.addEventListener("click", () => {
  if (choice.dataset.sequence !== selected || !request) selectClip(choice.dataset.sequence, true);
});
retry.addEventListener("click", () => selectClip(selected));
play.addEventListener("click", async () => {
  if (!clip) return;
  if (!video.paused) { video.pause(); return; }
  if (video.ended || frame === clip.times.length - 1) { video.currentTime = 0; showFrame(0); }
  try { await video.play(); }
  catch (error) {
    if (error.name !== "AbortError") status("The input video could not play. You can still scrub the mesh.", true);
  }
});
video.addEventListener("play", () => { play.textContent = "Pause"; startClock(); });
video.addEventListener("pause", () => { play.textContent = "Play"; stopClock(); });
video.addEventListener("ended", () => { if (clip) showFrame(clip.times.length - 1); });
slider.addEventListener("input", () => { if (clip) seek(Number(slider.value)); });
follow.addEventListener("change", () => { scene.follow = follow.checked; scene.resetView(); });
cloud.addEventListener("change", () => { scene.cloud.visible = cloud.checked; scene.render(); });
reset.addEventListener("click", () => scene.resetView());
document.addEventListener("visibilitychange", () => { if (document.hidden) video.pause(); });
canvas.addEventListener("webglcontextlost", () => { video.pause(); });

selectAppearance(selected);
if (typeof IntersectionObserver === "function") {
  const observer = new IntersectionObserver(entries => {
    if (entries[0].isIntersecting) {
      observer.disconnect();
      if (!request) selectClip(selected);
    }
  }, { rootMargin: "200px" });
  observer.observe(section);
} else {
  selectClip(selected);
}
