// Fake, local-only tag simulation for the booth attract screen.
// It never calls the FGA API (trial rate limits); the checks are illustrative.
type Dot = { name: string; color: string; x: number; y: number; vx: number; vy: number; shielded: boolean };

const NAMES = ["ana", "bo", "kai", "mei", "raj", "zoe"];
const COLORS = ["#eb5424", "#a855f7", "#22d3ee", "#a3e635", "#fbbf24", "#f472b6"];
const MAX_TICKER = 7;

export function startSim(canvas: HTMLCanvasElement, ticker: HTMLElement, isActive: () => boolean): void {
  const ctx = canvas.getContext("2d")!;
  const W = canvas.width;
  const H = canvas.height;
  const R = 16;
  const dots: Dot[] = NAMES.map((name, i) => ({
    name,
    color: COLORS[i],
    x: 80 + Math.random() * (W - 160),
    y: 60 + Math.random() * (H - 120),
    vx: 0,
    vy: 0,
    shielded: false,
  }));
  let it = 0;
  let lastTaggedBy = -1; // who tagged the current IT (tag-back target)
  let tagbackUntil = 0;
  let cooldownUntil = 0;
  let taggingOn = true;
  let nextRuleFlip = performance.now() + 14000;
  let nextShield = performance.now() + 6000;
  const flashes: Array<{ x: number; y: number; t: number; ok: boolean }> = [];
  const lastDenyAt = new Map<number, number>();

  function log(user: string, obj: string, ok: boolean, reason?: string): void {
    const li = document.createElement("li");
    li.className = ok ? "allow" : "deny";
    li.innerHTML =
      `<span class="fn">check</span>(user: <span class="u">player:${user}</span>, relation: <span class="rel">can_tag</span>, object: <span class="u">player:${obj}</span>) ` +
      (ok ? `<span class="res">→ ✅ allowed</span>` : `<span class="res">→ ❌ denied</span> <span class="why">${reason}</span>`);
    ticker.prepend(li);
    while (ticker.children.length > MAX_TICKER) ticker.lastElementChild?.remove();
  }

  function note(text: string): void {
    const li = document.createElement("li");
    li.className = "write";
    li.innerHTML = `<span class="fn">write</span>(${text})`;
    ticker.prepend(li);
    while (ticker.children.length > MAX_TICKER) ticker.lastElementChild?.remove();
  }

  let prev = performance.now();
  function frame(now: number): void {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    if (!isActive()) return;

    if (now > nextRuleFlip) {
      taggingOn = !taggingOn;
      note(`room:booth#tagging_on@user:* ${taggingOn ? "✚ added" : "✖ deleted"}`);
      nextRuleFlip = now + (taggingOn ? 16000 : 5000);
    }
    if (now > nextShield) {
      const cands = dots.map((_, i) => i).filter((i) => i !== it);
      const i = cands[Math.floor(Math.random() * cands.length)];
      const turnOn = !dots.some((d) => d.shielded);
      if (turnOn) dots[i].shielded = true;
      const target = turnOn ? dots[i] : dots.find((d) => d.shielded)!;
      if (!turnOn) target.shielded = false;
      note(`player:${target.name}#shielded@user:* ${turnOn ? "✚ added" : "✖ deleted"}`);
      nextShield = now + (turnOn ? 7000 : 9000);
    }

    const itDot = dots[it];
    // IT chases the nearest player; others flee IT and wander.
    let target = -1;
    let best = 1e9;
    dots.forEach((d, i) => {
      if (i === it) return;
      const dd = Math.hypot(d.x - itDot.x, d.y - itDot.y);
      if (dd < best) { best = dd; target = i; }
    });
    dots.forEach((d, i) => {
      let ax = (Math.random() - 0.5) * 300;
      let ay = (Math.random() - 0.5) * 300;
      if (i === it && target >= 0) {
        const t = dots[target];
        const dd = Math.hypot(t.x - d.x, t.y - d.y) || 1;
        ax += ((t.x - d.x) / dd) * 520;
        ay += ((t.y - d.y) / dd) * 520;
      } else {
        const dd = Math.hypot(d.x - itDot.x, d.y - itDot.y) || 1;
        if (dd < 220) { ax += ((d.x - itDot.x) / dd) * 380; ay += ((d.y - itDot.y) / dd) * 380; }
      }
      d.vx = (d.vx + ax * dt) * 0.97;
      d.vy = (d.vy + ay * dt) * 0.97;
      const max = i === it ? 210 : 175;
      const sp = Math.hypot(d.vx, d.vy);
      if (sp > max) { d.vx *= max / sp; d.vy *= max / sp; }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      if (d.x < R) { d.x = R; d.vx = Math.abs(d.vx); }
      if (d.x > W - R) { d.x = W - R; d.vx = -Math.abs(d.vx); }
      if (d.y < R + 26) { d.y = R + 26; d.vy = Math.abs(d.vy); }
      if (d.y > H - R) { d.y = H - R; d.vy = -Math.abs(d.vy); }
    });

    // Contact → simulated FGA check
    if (now > cooldownUntil) {
      dots.forEach((d, i) => {
        if (i === it || now < cooldownUntil) return;
        if (Math.hypot(d.x - itDot.x, d.y - itDot.y) > R * 2.2) return;
        let reason = "";
        if (!taggingOn) reason = "tagging_on is off";
        else if (d.shielded) reason = "target is shielded";
        else if (i === lastTaggedBy && now < tagbackUntil) reason = "tagback_blocked";
        if (reason) {
          if (now - (lastDenyAt.get(i) ?? 0) > 2500) {
            log(itDot.name, d.name, false, reason);
            flashes.push({ x: d.x, y: d.y, t: now, ok: false });
            lastDenyAt.set(i, now);
          }
          return;
        }
        log(itDot.name, d.name, true);
        flashes.push({ x: d.x, y: d.y, t: now, ok: true });
        lastTaggedBy = it;
        tagbackUntil = now + 5000;
        it = i;
        cooldownUntil = now + 1400;
        // Tagged player bursts away from the old IT
        const dd = Math.hypot(d.x - itDot.x, d.y - itDot.y) || 1;
        itDot.vx = ((itDot.x - d.x) / dd) * 260;
        itDot.vy = ((itDot.y - d.y) / dd) * 260;
      });
    }

    // Draw
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    for (let x = 40; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 40; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    if (!taggingOn) {
      ctx.fillStyle = "rgba(244,63,94,0.12)";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "rgba(244,63,94,0.9)";
      ctx.font = "700 22px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText("tagging_on: off", W / 2, 34);
    }
    for (let k = flashes.length - 1; k >= 0; k--) {
      const f = flashes[k];
      const age = (now - f.t) / 700;
      if (age > 1) { flashes.splice(k, 1); continue; }
      ctx.beginPath();
      ctx.arc(f.x, f.y, R + age * 50, 0, Math.PI * 2);
      ctx.strokeStyle = f.ok ? `rgba(163,230,53,${1 - age})` : `rgba(244,63,94,${1 - age})`;
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    dots.forEach((d, i) => {
      if (i === it) {
        const pulse = 1 + Math.sin(now / 150) * 0.15;
        ctx.beginPath();
        ctx.arc(d.x, d.y, R * 1.9 * pulse, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(235,84,36,0.25)";
        ctx.fill();
      }
      if (d.shielded) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, R + 8, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(34,211,238,0.9)";
        ctx.lineWidth = 3;
        ctx.setLineDash([6, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.arc(d.x, d.y, R, 0, Math.PI * 2);
      ctx.fillStyle = d.color;
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.font = "600 17px 'Avenir Next', 'Segoe UI', sans-serif";
      ctx.fillText(i === it ? `${d.name} · IT` : d.shielded ? `🛡 ${d.name}` : d.name, d.x, d.y - R - 8);
    });
  }
  requestAnimationFrame(frame);
}
