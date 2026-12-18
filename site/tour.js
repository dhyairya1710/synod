// Each step links to its original full-size capture with JavaScript disabled.
const steps = document.querySelectorAll('.steps a');
const screenImage = document.getElementById('screen');
for (const step of steps) {
  step.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    for (const item of steps) item.removeAttribute('aria-current');
    step.setAttribute('aria-current', 'step');
    screenImage.src = step.href;
    screenImage.alt = step.textContent.slice(3) + ' in Synod v0.1.0';
    document.getElementById('description').textContent = step.dataset.caption;
    document.getElementById('full').href = step.href;
    document.getElementById('expand').href = step.href;
  });
}
