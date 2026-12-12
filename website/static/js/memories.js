// Fictional pages remain readable as a single document without JavaScript.
const pages = document.querySelectorAll('#chapters article');
const back = document.querySelector('#previous');
const next = document.querySelector('#next');
const printBook = document.querySelector('#print');
let current = 0;

function showPage(index) {
  current = index;
  pages.forEach((page, i) => { page.hidden = i !== current; });
  document.querySelector('#position').textContent = (current + 1) + ' / ' + pages.length;
  back.disabled = current === 0;
  next.disabled = current === pages.length - 1;
}

back.addEventListener('click', () => {
  showPage(current - 1);
  if (back.disabled) next.focus();
});
next.addEventListener('click', () => {
  showPage(current + 1);
  if (next.disabled) back.focus();
});
printBook.addEventListener('click', () => window.print());
showPage(0);
document.querySelector('.turn').hidden = false;
printBook.hidden = false;
