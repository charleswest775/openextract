// The two views share one fixed set of fictional events. No file access, storage or network calls.
(() => {
  const records = [
    ['Apr 6', '8:12 AM', 'Message', 'Alex', 'Sam', 'There’s water under the kitchen sink again. Can you send someone this week?', true],
    ['Apr 6', '8:26 AM', 'Message', 'Sam', 'Alex', 'Yes, the plumber can come Wednesday morning. Will you be home?', true],
    ['Apr 6', '8:29 AM', 'Message', 'Alex', 'Sam', 'I’ll be there until noon.', false],
    ['Apr 8', '9:14 AM', 'Call', 'Sam', 'Alex', '2 min 17 sec', false],
    ['Apr 8', '11:38 AM', 'Message', 'Alex', 'Sam', 'The plumber replaced the supply line. The cabinet is still damp.', true],
    ['Apr 10', '4:05 PM', 'Message', 'Sam', 'Alex', 'We’ve scheduled the cabinet repair for Monday, April 13.', true],
  ];

  const get = id => document.getElementById(id);
  const paper = document.querySelector('article');
  function append(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  const choices = records.map(([date, time, type, from, to, text, selected], i) => {
    if (!i || date !== records[i - 1][0]) append(get('records'), 'h3', date + ', 2026');
    const row = append(get('records'), 'label');
    const box = append(row, 'input');
    box.type = 'checkbox';
    box.defaultChecked = selected;
    box.checked = selected;
    box.addEventListener('change', render);
    const body = append(row, 'span');
    append(body, 'strong', type === 'Call' ? from + ' called ' + to : from + ' to ' + to);
    append(body, 'small', time);
    append(body, 'span', text);
    return box;
  });

  function render() {
    const list = get('exhibits');
    list.replaceChildren();
    choices.forEach((box, index) => {
      if (!box.checked) return;
      const [date, time, type, from, to, text] = records[index];
      const number = String(list.childElementCount + 1).padStart(2, '0');
      const entry = append(list, 'li');
      append(entry, 'b', 'Exhibit ' + number);
      append(entry, 'span', date + ', 2026 · ' + time);
      append(entry, 'strong', type + ' · ' + from + ' to ' + to);
      append(entry, 'p', text);
    });
    const count = list.childElementCount;
    get('count').textContent = count + ' of ' + records.length + ' selected';
    get('toggle').textContent = count === records.length ? 'Clear all' : 'Select all';
    get('print').disabled = paper.hidden = !count;
    get('empty').hidden = count !== 0;
  }

  get('toggle').addEventListener('click', () => {
    const select = choices.some(box => !box.checked);
    choices.forEach(box => { box.checked = select; });
    render();
  });
  get('reset').addEventListener('click', () => {
    choices.forEach(box => { box.checked = box.defaultChecked; });
    render();
  });
  get('print').addEventListener('click', () => window.print());
  render();
  document.querySelector('.workspace').hidden = false;
})();
