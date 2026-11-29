// Shared, server-backed city feed (opt-in). Resident observations only — rendered in its own
// block, never merged into sensor readings or the forecast. City-level: no coordinates, names or
// health details are sent; items expire after 24 h and can be reported for removal.
import { api } from './core.js';

const $ = (s) => document.querySelector(s);
const LABEL_KEYS = { haze: 'conditionHaze', smoke: 'conditionSmoke', dust: 'conditionDust', clear: 'conditionClear' };

/** City-level name for the current place, or '' when it is only coordinates (never sent). */
export function cityFromPlace(place) {
  const s = String(place ?? '').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || /\d/.test(s)) return '';
  return s.slice(0, 60);
}

export function createCityFeedUi({ state, h, t }) {
  let loadedFor = '';
  let seq = 0;

  const city = () => cityFromPlace(state.cond?.place);
  const say = (msg) => { $('#cityfeed-status').textContent = msg; };
  const timeAgo = (iso) => new Intl.DateTimeFormat(state.lang === 'hi' ? 'hi-IN' : 'en', { timeStyle: 'short' }).format(new Date(iso));

  function renderItems(data) {
    const list = $('#cityfeed-list');
    list.replaceChildren(...data.items.map((item) => {
      const label = t(state.lang, LABEL_KEYS[item.condition]);
      return h('li', {},
        h('strong', {}, label),
        h('span', {}, timeAgo(item.createdAt)),
        h('span', { class: 'checkin-unverified' }, t(state.lang, 'checkinUnverified')),
        h('button', {
          type: 'button', class: 'ghost dark-ghost cityfeed-report', 'data-id': item.id,
          'aria-label': `${t(state.lang, 'cityFeedReport')}: ${label}, ${timeAgo(item.createdAt)}`,
        }, t(state.lang, 'cityFeedReport')));
    }));
    $('#cityfeed-empty').hidden = data.items.length > 0;
  }

  async function refresh({ force = false } = {}) {
    const name = city();
    $('#cityfeed-city').textContent = name || '—';
    $('#cityfeed-submit').disabled = !name || !$('#cityfeed-consent').checked;
    if (!name) {
      $('#cityfeed-list').replaceChildren();
      $('#cityfeed-empty').hidden = false;
      say(state.cond ? t(state.lang, 'cityFeedNeedsCity') : '');
      return;
    }
    if (!force && loadedFor === name) return;
    const mine = ++seq;
    try {
      const data = await api(`/api/community/checkins?city=${encodeURIComponent(name)}`);
      if (mine !== seq) return;
      loadedFor = name;
      renderItems(data);
    } catch (err) {
      if (mine !== seq) return;
      if (/turned off/i.test(err.message)) { $('#cityfeed').hidden = true; return; }
      $('#cityfeed-list').replaceChildren();
      $('#cityfeed-empty').hidden = false;
      say(err.message);
    }
  }

  function init() {
    const consent = $('#cityfeed-consent');
    consent.addEventListener('change', () => { $('#cityfeed-submit').disabled = !consent.checked || !city(); });

    $('#cityfeed-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = city();
      if (!consent.checked || !name) return;
      const button = $('#cityfeed-submit');
      button.disabled = true;
      try {
        await api('/api/community/checkins', { city: name, condition: $('#cityfeed-condition').value, consent: true });
        consent.checked = false;
        say(t(state.lang, 'cityFeedPosted'));
        await refresh({ force: true });
      } catch (err) {
        say(err.message);
      } finally {
        button.disabled = !consent.checked || !city();
      }
    });

    $('#cityfeed-list').addEventListener('click', async (event) => {
      const button = event.target.closest('.cityfeed-report');
      if (!button) return;
      button.disabled = true;
      try {
        const out = await api('/api/community/report', { id: button.dataset.id });
        say(t(state.lang, out.hidden ? 'cityFeedHidden' : 'cityFeedReported'));
        // Move focus as soon as the result is announced: the disabled button has already lost it, and
        // waiting for the list to re-render would leave keyboard and screen-reader users on <body>.
        $('#cityfeed-status').focus();
        await refresh({ force: true });
      } catch (err) {
        say(err.message);
        button.disabled = false;
      }
      // The reported row may be gone; keep keyboard focus somewhere stable and announced.
      if (!document.body.contains(button) || button.disabled) $('#cityfeed-status').focus();
    });

    $('#cityfeed-refresh').addEventListener('click', () => refresh({ force: true }));
  }

  return { init, refresh, render: () => refresh({ force: true }) };
}
