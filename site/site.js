const root = document.documentElement;
document.querySelector('.theme').addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('cb-theme', root.dataset.theme);
});

const rows = [...document.querySelectorAll('tbody tr[data-ending]')];
const buttons = [...document.querySelectorAll('.filters button')];
buttons.forEach((button) =>
  button.addEventListener('click', () => {
    buttons.forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
    const tag = button.dataset.tag;
    rows.forEach((row) => {
      row.hidden = tag !== 'all' && row.dataset.ending !== tag;
    });
  })
);

const tip = document.querySelector('.tip');
// A tip the pointer opens grows out of the side it hangs on. One that follows another, or the keyboard, is there at once.
const show = (target, instant) => {
  tip.textContent = '';
  const title = document.createElement('strong');
  title.textContent = target.dataset.tip;
  tip.append(title);
  if (target.dataset.list) {
    const list = document.createElement('span');
    list.textContent = target.dataset.list;
    tip.append(list);
  }
  tip.toggleAttribute('data-instant', instant);
  tip.hidden = false;
  const box = target.getBoundingClientRect();
  const left = Math.min(Math.max(8, box.left + box.width / 2 - tip.offsetWidth / 2), innerWidth - tip.offsetWidth - 8);
  const above = box.top - tip.offsetHeight - 8;
  tip.dataset.side = above < 8 ? 'below' : 'above';
  tip.style.left = `${left + scrollX}px`;
  tip.style.top = `${(above < 8 ? box.bottom + 8 : above) + scrollY}px`;
};
// The first tooltip waits a beat so sweeping the cursor across the table does not flash one.
// While one is open, or just after it closed, the next opens at once.
let tipTimer;
let tipClosedAt = 0;
const hide = () => {
  clearTimeout(tipTimer);
  if (!tip.hidden) tipClosedAt = performance.now();
  tip.hidden = true;
};
document.addEventListener('pointerover', (event) => {
  const target = event.target.closest('[data-tip]');
  if (!target) {
    hide();
    return;
  }
  clearTimeout(tipTimer);
  if (!tip.hidden || performance.now() - tipClosedAt < 400) show(target, true);
  else tipTimer = setTimeout(() => show(target, false), 150);
});
document.addEventListener('focusin', (event) => {
  const target = event.target.closest('[data-tip]');
  if (target) show(target, true);
});
document.addEventListener('focusout', hide);
addEventListener('scroll', hide, { passive: true });

// The nav marks the section that lies across the middle of the screen.
const links = [...document.querySelectorAll('.top nav a[href^="#"]')];
const spy = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of links) {
        if (link.hash === `#${entry.target.id}`) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
  },
  { rootMargin: '-50% 0px -50% 0px' }
);
for (const part of document.querySelectorAll('main > section')) spy.observe(part);

const canHover = matchMedia('(hover:hover) and (pointer:fine)').matches;
const loader = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.src = entry.target.dataset.src;
      entry.target.preload = 'metadata';
      loader.unobserve(entry.target);
    }
  },
  { rootMargin: '600px 0px' }
);
document.querySelectorAll('.ev-media').forEach((media) => {
  const video = media.querySelector('video');
  const bar = media.querySelector('.ev-bar');
  // A recording with a picture of its own keeps it until it plays, so the page names the time its preview starts at.
  let start = Number(video.dataset.start ?? 0);
  loader.observe(video);
  const playing = () => media.classList.contains('playing');
  video.addEventListener('timeupdate', () => {
    if (video.duration) bar.style.transform = `scaleX(${video.currentTime / video.duration})`;
  });
  video.addEventListener('ended', () => {
    if (!playing()) {
      video.currentTime = 0;
      video.play().catch(() => {});
    }
  });
  if (canHover) {
    media.addEventListener('pointerenter', () => {
      if (playing()) return;
      media.classList.add('preview');
      if (start) video.currentTime = start;
      start = 0;
      video.play().catch(() => {});
    });
    media.addEventListener('pointerleave', () => {
      if (playing()) return;
      media.classList.remove('preview');
      video.pause();
    });
  }
  media.querySelector('.ev-play').addEventListener('click', () => {
    media.classList.remove('preview');
    media.classList.add('playing');
    video.controls = true;
    video.muted = false;
    video.currentTime = 0;
    video.play().catch(() => {});
  });
});

const copy = document.querySelector('.copy');
const status = document.querySelector('[role=status]');
let reset;
copy.addEventListener('click', async () => {
  const text = document.querySelector('.prompt-src').value;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  copy.dataset.state = 'done';
  status.textContent = 'Prompt copied to clipboard';
  clearTimeout(reset);
  reset = setTimeout(() => {
    copy.dataset.state = 'idle';
    status.textContent = '';
  }, 2200);
});

fetch('https://api.github.com/repos/anchorbrowser/commerce-bench')
  .then((response) => (response.ok ? response.json() : null))
  .then((data) => {
    if (!data || !(data.stargazers_count > 0)) return;
    const count = document.querySelector('.star-n');
    count.textContent = data.stargazers_count.toLocaleString('en');
    count.hidden = false;
  })
  .catch(() => {});

const section = document.querySelector('#models');
if (section) {
  // On a narrow screen the notes on how the board was measured are folded away. A wide screen has nothing to
  // open them with, so there they are open, also after the window is made wider.
  const notes = section.querySelector('.m-method');
  const narrow = matchMedia('(max-width:640px)');
  const fold = () => {
    notes.open = !narrow.matches;
  };
  fold();
  narrow.addEventListener('change', fold);
  // On a narrow screen the grid scrolls sideways. Its right edge fades while there is more of it to scroll to.
  const frame = section.querySelector('.g-wrap');
  const grid = frame.firstElementChild;
  const more = () => frame.classList.toggle('more', grid.scrollWidth - grid.clientWidth - grid.scrollLeft > 4);
  grid.addEventListener('scroll', more, { passive: true });
  new ResizeObserver(more).observe(grid);
  // Pointing at a model in the table, the plot or the grid marks it in all three.
  const mark = (target) => {
    const model = target?.closest?.('[data-m]')?.dataset.m ?? null;
    for (const item of section.querySelectorAll('[data-m]')) item.classList.toggle('hot', item.dataset.m === model);
  };
  section.addEventListener('pointerover', (event) => mark(event.target));
  section.addEventListener('pointerleave', () => mark(null));
  section.addEventListener('focusin', (event) => mark(event.target));
  section.addEventListener('focusout', () => mark(null));
}
