export function showLawyers(lawyers) {
  const section = document.getElementById('lawyers');
  const viewport = section.querySelector('.wl-team-window');
  const track = section.querySelector('.wl-team-track');
  const list = track.querySelector('ul');
  const controls = section.querySelector('.wl-team-controls');
  const toggle = controls.querySelector('.wl-team-toggle');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const photos = new Set();

  for (const lawyer of lawyers) {
    const name = typeof lawyer?.name === 'string' && lawyer.name.trim();
    const photo = lawyer?.photo;
    if (!name || typeof photo !== 'string' || !/^[\p{L}\p{N}_-]+\.(webp|avif|png|jpe?g)$/iu.test(photo) || photos.has(photo)) continue;
    photos.add(photo);

    const item = document.createElement('li');
    const image = new Image(480, 480);
    image.alt = ''; // The adjacent name identifies the portrait.
    image.draggable = false;
    image.decoding = 'async';
    image.fetchPriority = 'low';
    image.addEventListener('error', () => {
      item.remove();
      layout();
    }, {once:true});
    image.src = new URL(photo, import.meta.url).href;
    item.append(image);
    if (typeof lawyer.role === 'string' && lawyer.role.trim()) {
      const role = document.createElement('span');
      role.className = 'wl-team-role';
      role.textContent = lawyer.role.trim();
      item.append(role);
    }
    item.append(name);
    list.append(item);
  }
  if (!list.childElementCount) return;

  let cycle = 0;
  let position = 0;
  let frame = 0;
  let lastTime = 0;
  let resumeAt = 0;
  let visible = false;
  let paused = motion.matches;
  let hovering = false;
  let drag = null;
  let stepAnimation = null;

  function move(distance) {
    // The repeated lists extend to the left in RTL. Wrap by exactly one list.
    position = ((position + distance) % cycle + cycle) % cycle;
    track.style.transform = 'translate3d(' + position + 'px,0,0)';
  }

  function layout() {
    const count = list.childElementCount;
    section.hidden = !count;
    section.classList.toggle('wl-team-single', count === 1);
    controls.hidden = count < 2;
    while (track.lastElementChild !== list) track.lastElementChild.remove();
    stepAnimation = null;
    const fraction = cycle ? position / cycle : 0;
    cycle = count > 1 ? list.getBoundingClientRect().width : 0;
    viewport.style.maxWidth = cycle ? cycle + 'px' : '';
    if (cycle) {
      // The viewport is at most one full list, so a single copy covers every offset.
      const copy = list.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      track.append(copy);
      position = fraction * cycle;
      move(0);
    } else {
      position = 0;
      track.style.transform = '';
    }
    schedule();
  }

  function schedule() {
    cancelAnimationFrame(frame);
    lastTime = 0;
    if (!cycle || !visible || document.hidden || drag) return;
    if (!stepAnimation && (paused || hovering)) return;
    frame = requestAnimationFrame(animate);
  }

  function animate(now) {
    const elapsed = lastTime ? Math.min(now - lastTime, 50) : 0;
    lastTime = now;
    if (stepAnimation) {
      const progress = Math.min(1, (now - stepAnimation.start) / 300);
      const distance = stepAnimation.distance * (1 - (1 - progress) ** 3);
      move(distance - stepAnimation.moved);
      stepAnimation.moved = distance;
      if (progress === 1) {
        stepAnimation = null;
        schedule();
        return;
      }
    } else if (now > resumeAt) {
      const ramp = Math.min(1, (now - resumeAt) / 800);
      move(13 * ramp * elapsed / 1000);
    }
    frame = requestAnimationFrame(animate);
  }

  function setPaused(value) {
    paused = value;
    toggle.setAttribute('aria-label', paused ? 'تشغيل الحركة' : 'إيقاف الحركة');
    toggle.querySelector('path').setAttribute('d', paused ? 'M7 4l12 8-12 8z' : 'M8 5v14M16 5v14');
    if (!paused) resumeAt = performance.now();
    schedule();
  }

  function step(direction) {
    if (!cycle || drag) return;
    const distance = direction * cycle / list.childElementCount;
    resumeAt = performance.now() + 1800;
    if (motion.matches) move(distance);
    else stepAnimation = {start:performance.now(), distance, moved:0};
    schedule();
  }

  toggle.addEventListener('click', () => setPaused(!paused));
  for (const button of controls.querySelectorAll('[data-step]')) {
    button.addEventListener('click', () => step(Number(button.dataset.step)));
  }
  controls.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    step(event.key === 'ArrowLeft' ? 1 : -1);
  });
  controls.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) setPaused(true);
  });
  motion.addEventListener('change', () => {
    stepAnimation = null;
    setPaused(motion.matches);
  });

  viewport.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse') return;
    hovering = true;
    schedule();
  });
  viewport.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'mouse') return;
    hovering = false;
    resumeAt = performance.now() + 500;
    schedule();
  });
  viewport.addEventListener('pointerdown', event => {
    if (!cycle || !event.isPrimary || event.button !== 0) return;
    drag = {id:event.pointerId, x:event.clientX};
    stepAnimation = null;
    viewport.setPointerCapture(drag.id);
    schedule();
  });
  function updateDrag(event) {
    if (event.pointerId !== drag?.id || !cycle) return;
    move(event.clientX - drag.x);
    drag.x = event.clientX;
  }
  viewport.addEventListener('pointermove', updateDrag);
  viewport.addEventListener('pointerup', updateDrag);
  viewport.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== drag?.id) return;
    drag = null;
    resumeAt = performance.now() + 1400;
    schedule();
  });

  document.addEventListener('visibilitychange', schedule);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    observer.observe(viewport);
  } else visible = true;
  if ('ResizeObserver' in window) new ResizeObserver(layout).observe(list);
  else window.addEventListener('resize', layout);
  setPaused(paused);
  layout();
}
