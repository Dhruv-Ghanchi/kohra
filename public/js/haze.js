// Hero haze: particle density follows live PM2.5, drift follows live wind speed.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

export function createHaze(canvas) {
  const ctx = canvas.getContext('2d');
  let parts = [];
  let wind = 1;
  let raf = 0;
  let visible = true;

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = canvas.clientWidth * dpr;
    canvas.height = canvas.clientHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function spawn(w, h) {
    return { x: Math.random() * w, y: Math.random() * h, r: 1 + Math.random() * 3.5, a: 0.08 + Math.random() * 0.35, vy: (Math.random() - 0.5) * 0.15, k: 0.4 + Math.random() };
  }

  function draw() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    for (const p of parts) {
      p.x += wind * 0.25 * p.k;
      p.y += p.vy;
      if (p.x > w + 5) p.x = -5;
      if (p.y < -5 || p.y > h + 5) p.y = Math.random() * h;
      ctx.globalAlpha = p.a;
      ctx.fillStyle = p.r > 3 ? '#e39b2d' : '#d8d6c6';
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!reduced.matches && visible) raf = requestAnimationFrame(draw);
  }

  function restart() {
    cancelAnimationFrame(raf);
    draw();
  }

  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) restart(); }).observe(canvas);
  addEventListener('resize', () => { resize(); restart(); });
  resize();

  return {
    /** pm: µg/m³ PM2.5, ws: wind m/s */
    set(pm, ws) {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const n = Math.round(Math.min(Math.max(pm * 3, 25), 1100));
      parts = Array.from({ length: n }, () => spawn(w, h));
      wind = Math.max(0.2, ws ?? 1);
      document.documentElement.style.setProperty('--haze', String(Math.min(pm / 250, 1).toFixed(2)));
      restart();
    },
  };
}
