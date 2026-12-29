const language = document.querySelector('.language');
const navigation = document.querySelector('nav');
const languageButtons = language.querySelectorAll('button');

function selectLanguage(value) {
  document.documentElement.lang = value;
  document.title = value === 'ru' ? 'Memrova · Одна память для всех агентов' : 'Memrova · One memory. Every agent.';
  navigation.setAttribute('aria-label', value === 'ru' ? 'Главная навигация' : 'Main navigation');
  for (const button of languageButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.language === value));
  }
}

for (const button of languageButtons) {
  button.addEventListener('click', () => selectLanguage(button.dataset.language));
}
language.hidden = false;

const actions = document.querySelector('.demo-actions');
const simulateMissing = document.querySelector('#missing');
const continueButton = document.querySelector('#continue');
const resetButton = document.querySelector('#reset');
const waiting = document.querySelector('#waiting');
const received = document.querySelector('#received');
const notice = document.querySelector('#missing-notice');
const source = document.querySelector('#synthetic-source');

function showHandoff() {
  waiting.hidden = true;
  notice.hidden = !simulateMissing.checked;
  received.hidden = false;
  resetButton.hidden = false;
}

continueButton.addEventListener('click', showHandoff);
document.querySelector('#source-link').addEventListener('click', () => {
  source.open = true;
  source.querySelector('summary').focus();
});
simulateMissing.addEventListener('change', () => {
  if (!received.hidden) showHandoff();
});
resetButton.addEventListener('click', () => {
  source.open = false;
  if (location.hash === '#synthetic-source') history.replaceState(null, '', '#demo');
  simulateMissing.checked = true;
  received.hidden = true;
  notice.hidden = true;
  waiting.hidden = false;
  continueButton.focus();
  resetButton.hidden = true;
});
actions.hidden = false;
