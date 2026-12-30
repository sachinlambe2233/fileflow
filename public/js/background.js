/**
 * FileFlow Lightweight Interactive Ambient Canvas
 * - Soft floating connection nodes + faint proximity links
 * - Occasional luminous data-packet dots gliding between connected nodes
 * - Smooth cursor repulsion/tether & ambient spotlight on desktop pointers
 * - Touch devices run calm automatic motion (no mouse tracking overhead)
 * - Adapts speed, density, and palette by screen state, viewport size, & theme
 * - Automatically throttles (~30fps) during active transfers to protect throughput
 * - Pauses completely when tab is hidden; respects prefers-reduced-motion
 */
(function (root) {
  'use strict';

  const canvas = document.getElementById('bgCanvas');
  const cursorGlow = document.getElementById('sceneCursorGlow');
  if (!canvas || !canvas.getContext) return;

  const ctx = canvas.getContext('2d', { alpha: true });
  const prefersReduced =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isTouchOnly =
    window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches;
  const isLowPower =
    (typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 4) ||
    (typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 4);

  const SCREEN_PROFILES = {
    home: { speed: 1.0, density: 1.0, packets: true, linkAlpha: 0.22, fps: 50 },
    join: { speed: 0.95, density: 0.9, packets: true, linkAlpha: 0.2, fps: 45 },
    connected: { speed: 1.05, density: 0.95, packets: true, linkAlpha: 0.25, fps: 50 },
    direction: { speed: 0.9, density: 0.85, packets: true, linkAlpha: 0.22, fps: 45 },
    'send-select': { speed: 0.5, density: 0.65, packets: false, linkAlpha: 0.14, fps: 30 },
    'receive-approve': { speed: 0.5, density: 0.65, packets: false, linkAlpha: 0.14, fps: 30 },
    transferring: { speed: 1.4, density: 0.8, packets: true, linkAlpha: 0.24, fps: 30 }, // keep CPU light for WebRTC!
    completed: { speed: 0.8, density: 0.9, packets: true, linkAlpha: 0.22, fps: 40 },
    failed: { speed: 0.35, density: 0.5, packets: false, linkAlpha: 0.12, fps: 24 },
  };

  let currentScreen = document.body.getAttribute('data-screen') || 'home';
  let width = 0;
  let height = 0;
  let dpr = 1;
  let nodes = [];
  let packets = [];
  let rafId = null;
  let lastFrameTs = 0;
  let isHidden = document.hidden;

  // Smooth pointer state (desktop only)
  const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false };
  let scrollTargetY = window.scrollY || 0;
  let scrollSmoothY = scrollTargetY;

  function getPalette() {
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';
    const isLight = theme === 'light';
    if (currentScreen === 'completed') {
      return {
        node: isLight ? 'rgba(5, 150, 105, 0.55)' : 'rgba(52, 211, 153, 0.68)',
        nodeAlt: isLight ? 'rgba(8, 145, 178, 0.5)' : 'rgba(34, 211, 238, 0.65)',
        lineRgb: isLight ? '5, 150, 105' : '52, 211, 153',
        packet: isLight ? '#059669' : '#5eead4',
      };
    }
    if (currentScreen === 'failed') {
      return {
        node: isLight ? 'rgba(100, 116, 139, 0.45)' : 'rgba(148, 163, 184, 0.42)',
        nodeAlt: isLight ? 'rgba(217, 119, 6, 0.42)' : 'rgba(251, 191, 36, 0.45)',
        lineRgb: isLight ? '100, 116, 139' : '148, 163, 184',
        packet: '#fbbf24',
      };
    }
    return {
      node: isLight ? 'rgba(79, 70, 229, 0.48)' : 'rgba(129, 140, 248, 0.62)',
      nodeAlt: isLight ? 'rgba(8, 145, 178, 0.48)' : 'rgba(34, 211, 238, 0.64)',
      lineRgb: isLight ? '79, 70, 229' : '99, 102, 241',
      packet: isLight ? '#0891b2' : '#67e8f9',
    };
  }

  function computeNodeCount() {
    const area = width * height;
    const profile = SCREEN_PROFILES[currentScreen] || SCREEN_PROFILES.home;
    let base;
    if (width < 640) base = 16;
    else if (width < 1024) base = 26;
    else if (width < 1600) base = 38;
    else base = Math.min(54, Math.round(area / 38000));

    if (isLowPower) base = Math.round(base * 0.68);
    return Math.max(10, Math.round(base * profile.density));
  }

  function seedNodes() {
    const count = computeNodeCount();
    const next = [];
    for (let i = 0; i < count; i += 1) {
      const existing = nodes[i];
      if (existing) {
        existing.x = Math.min(Math.max(existing.x, 0), width);
        existing.y = Math.min(Math.max(existing.y, 0), height);
        next.push(existing);
      } else {
        const angle = Math.random() * Math.PI * 2;
        const speed = 0.16 + Math.random() * 0.28;
        next.push({
          x: Math.random() * width,
          y: Math.random() * height,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          r: 1.6 + Math.random() * 2.1,
          alt: i % 3 === 0,
          pulsePhase: Math.random() * Math.PI * 2,
        });
      }
    }
    nodes = next;
    packets = [];
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, isLowPower ? 1.25 : 1.5);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seedNodes();
    if (prefersReduced) drawFrame(performance.now());
  }

  function maybeSpawnPacket() {
    const profile = SCREEN_PROFILES[currentScreen] || SCREEN_PROFILES.home;
    if (!profile.packets || packets.length >= (currentScreen === 'transferring' ? 8 : 4) || nodes.length < 2) {
      return;
    }
    if (Math.random() > (currentScreen === 'transferring' ? 0.12 : 0.045)) return;

    const aIdx = Math.floor(Math.random() * nodes.length);
    const maxDist = width < 640 ? 135 : 190;
    for (let j = 0; j < nodes.length; j += 1) {
      if (j === aIdx) continue;
      const dx = nodes[aIdx].x - nodes[j].x;
      const dy = nodes[aIdx].y - nodes[j].y;
      if (dx * dx + dy * dy < maxDist * maxDist) {
        packets.push({ from: nodes[aIdx], to: nodes[j], progress: 0, speed: 0.014 + Math.random() * 0.014 });
        break;
      }
    }
  }

  function drawFrame(ts) {
    const profile = SCREEN_PROFILES[currentScreen] || SCREEN_PROFILES.home;
    const palette = getPalette();
    const maxDist = width < 640 ? 128 : width < 1200 ? 158 : 182;
    const maxDistSq = maxDist * maxDist;

    // Gentle scroll parallax smoothing
    scrollSmoothY += (scrollTargetY - scrollSmoothY) * 0.08;
    document.documentElement.style.setProperty('--bg-scroll-y', `${Math.min(scrollSmoothY, 600).toFixed(1)}px`);

    // Smooth cursor spotlight follow (desktop only)
    if (!isTouchOnly && !prefersReduced && cursorGlow) {
      if (pointer.active) {
        pointer.x += (pointer.tx - pointer.x) * 0.1;
        pointer.y += (pointer.ty - pointer.y) * 0.1;
        cursorGlow.style.transform = `translate3d(${pointer.x.toFixed(1)}px, ${pointer.y.toFixed(1)}px, 0)`;
      }
    }

    ctx.clearRect(0, 0, width, height);

    // Move nodes
    const speedFactor = prefersReduced ? 0 : profile.speed;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      n.x += n.vx * speedFactor;
      n.y += n.vy * speedFactor;

      // Gentle cursor interaction (subtle magnetic drift away from direct center)
      if (!isTouchOnly && pointer.active && !prefersReduced) {
        const dx = n.x - pointer.x;
        const dy = n.y - pointer.y;
        const dSq = dx * dx + dy * dy;
        const influence = 175;
        if (dSq > 1 && dSq < influence * influence) {
          const d = Math.sqrt(dSq);
          const push = ((influence - d) / influence) * 0.35;
          n.x += (dx / d) * push;
          n.y += (dy / d) * push;
        }
      }

      // Wrap smoothly at edges
      const margin = 24;
      if (n.x < -margin) n.x = width + margin;
      else if (n.x > width + margin) n.x = -margin;
      if (n.y < -margin) n.y = height + margin;
      else if (n.y > height + margin) n.y = -margin;
    }

    // Draw proximity constellation links
    ctx.lineWidth = 1;
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dSq = dx * dx + dy * dy;
        if (dSq < maxDistSq) {
          const alpha = (1 - dSq / maxDistSq) * profile.linkAlpha;
          ctx.strokeStyle = `rgba(${palette.lineRgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      // Soft cursor tether lines (desktop hover)
      if (!isTouchOnly && pointer.active && !prefersReduced) {
        const cdx = a.x - pointer.x;
        const cdy = a.y - pointer.y;
        const cdSq = cdx * cdx + cdy * cdy;
        const tetherSq = 185 * 185;
        if (cdSq < tetherSq) {
          const alpha = (1 - cdSq / tetherSq) * 0.28;
          ctx.strokeStyle = `rgba(${palette.lineRgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.stroke();
        }
      }
    }

    // Draw travelling luminous data packets
    if (!prefersReduced) {
      maybeSpawnPacket();
      for (let i = packets.length - 1; i >= 0; i -= 1) {
        const p = packets[i];
        p.progress += p.speed * (currentScreen === 'transferring' ? 1.5 : 1);
        if (p.progress >= 1) {
          packets.splice(i, 1);
          continue;
        }
        const px = p.from.x + (p.to.x - p.from.x) * p.progress;
        const py = p.from.y + (p.to.y - p.from.y) * p.progress;
        const fade = Math.sin(p.progress * Math.PI);
        ctx.save();
        ctx.globalAlpha = Math.max(0.1, fade * 0.9);
        ctx.fillStyle = palette.packet;
        ctx.beginPath();
        ctx.arc(px, py, 2.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Draw softly glowing nodes
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const breathe = prefersReduced ? 1 : 0.85 + 0.25 * Math.sin(ts * 0.0018 + n.pulsePhase);
      const r = n.r * breathe;

      // Soft outer halo
      ctx.beginPath();
      ctx.arc(n.x, n.y, r * 2.5, 0, Math.PI * 2);
      ctx.fillStyle = n.alt ? palette.nodeAlt : palette.node;
      ctx.globalAlpha = 0.14;
      ctx.fill();

      // Core dot
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.globalAlpha = 0.85;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function loop(ts) {
    if (isHidden || prefersReduced) {
      rafId = null;
      return;
    }
    const profile = SCREEN_PROFILES[currentScreen] || SCREEN_PROFILES.home;
    const minInterval = 1000 / profile.fps;
    if (ts - lastFrameTs >= minInterval) {
      lastFrameTs = ts;
      drawFrame(ts);
    }
    rafId = window.requestAnimationFrame(loop);
  }

  function start() {
    if (rafId || isHidden || prefersReduced) return;
    lastFrameTs = 0;
    rafId = window.requestAnimationFrame(loop);
  }

  function setScreen(screenName) {
    const next = screenName || 'home';
    currentScreen = next;
    document.body.setAttribute('data-screen', next);
    seedNodes();
    if (prefersReduced) drawFrame(performance.now());
  }

  // Event listeners
  let resizeTimer = null;
  window.addEventListener(
    'resize',
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 120);
    },
    { passive: true }
  );

  window.addEventListener(
    'scroll',
    () => {
      scrollTargetY = window.scrollY || 0;
    },
    { passive: true }
  );

  if (!isTouchOnly && !prefersReduced) {
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType === 'touch') return;
        pointer.tx = e.clientX;
        pointer.ty = e.clientY;
        if (!pointer.active) {
          pointer.x = e.clientX;
          pointer.y = e.clientY;
          pointer.active = true;
          if (cursorGlow) cursorGlow.classList.add('is-active');
        }
      },
      { passive: true }
    );

    document.addEventListener('pointerleave', () => {
      pointer.active = false;
      if (cursorGlow) cursorGlow.classList.remove('is-active');
    });
  }

  document.addEventListener('visibilitychange', () => {
    isHidden = document.hidden;
    document.body.classList.toggle('is-bg-paused', isHidden);
    if (isHidden) {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else {
      start();
    }
  });

  // Boot
  resize();
  setScreen(currentScreen);
  if (!prefersReduced) {
    start();
  } else {
    drawFrame(performance.now());
  }

  root.FileFlowBackground = { setScreen, refresh: () => drawFrame(performance.now()) };
})(window);
