// Keep the default link to every platform on mobile, unknown systems and without JS.
(() => {
  const link = document.getElementById('get-app');
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (/^Mac/i.test(platform) && navigator.maxTouchPoints > 1);
  const system = /^Win/i.test(platform) ? 'Windows' : /^Mac/i.test(platform) ? 'Mac' :
    /^Linux/i.test(platform) && !/CrOS/i.test(navigator.userAgent) ? 'Linux' : null;
  if (system && !mobile) {
    link.href = '/download/' + system.toLowerCase();
    link.querySelector('span').textContent = 'Download for ' + system;
  }

  const caption = document.getElementById('peek-switch');
  const img = document.getElementById('peek-image');
  const alts = {
    messages: img.alt,
    'people-list': 'Messages and calls with Theo, together in date order.',
    photos: 'A gallery of landscape photos with a list of albums.',
    voicemail: 'A list of voicemails and controls to play the selected recording.'
  };
  const buttons = caption.querySelectorAll('button');
  buttons.forEach(button => {
    button.addEventListener('click', () => {
      const id = button.dataset.shot;
      buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      img.alt = alts[id];
      img.srcset = '/img/home/' + id + '-1200.webp 1200w, /img/home/' + id + '-2000.webp 2000w';
      img.src = '/img/home/' + id + '-1200.webp';
    });
  });
  caption.hidden = false;

  const menu = document.getElementById('site-menu');
  const toggle = document.getElementById('menu-switch');
  toggle.hidden = false;
  function setMenu(open) {
    toggle.setAttribute('aria-expanded', String(open));
    menu.classList.toggle('is-open', open);
  }
  toggle.addEventListener('click', () => {
    const open = !menu.classList.contains('is-open');
    setMenu(open);
    if (open) menu.querySelector('a').focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.classList.contains('is-open')) {
      setMenu(false);
      toggle.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!toggle.contains(event.target)) setMenu(false);
  });
  document.addEventListener('focusin', event => {
    if (event.target !== toggle && !menu.contains(event.target)) setMenu(false);
  });
})();
