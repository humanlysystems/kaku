// Counts the playground's time down in the bar, and opens the ended page once it is over.
(() => {
  const bar = document.querySelector(".pg-bar");
  const left = bar && bar.querySelector(".pg-left");
  if (!bar || !left) return;
  const endsAt = Date.now() + Number(bar.dataset.leftMs);
  const tick = () => {
    const ms = endsAt - Date.now();
    if (ms <= 0) return location.reload();
    left.textContent = `${Math.max(1, Math.ceil(ms / 60000))} min left`;
    setTimeout(tick, Math.min(ms, 15000));
  };
  tick();
  // A page restored by Back after the time is up shows the ended page, not the old copy.
  addEventListener("pageshow", (event) => {
    if (event.persisted && Date.now() >= endsAt) location.reload();
  });
})();
