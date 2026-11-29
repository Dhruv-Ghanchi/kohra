import {
  checkinFromHash, checkinShareUrl, clearCheckins, createCheckin, readCheckins, saveCheckin,
} from './community.js';

const $ = (selector) => document.querySelector(selector);
const checkinLabelKeys = {
  haze: 'conditionHaze',
  smoke: 'conditionSmoke',
  dust: 'conditionDust',
  clear: 'conditionClear',
};

export function createCommunityCheckinUi({ state, h, t }) {
  let pendingCheckin = null;

  function checkinTimestamp(value) {
    return new Intl.DateTimeFormat(state.lang === 'hi' ? 'hi-IN' : 'en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(value));
  }

  function renderFeed() {
    const feed = $('#checkin-feed');
    try {
      const { items, discarded } = readCheckins(window.localStorage);
      feed.replaceChildren(...items.map(({ report }) => h('li', {},
        h('strong', {}, `${report.place}: ${t(state.lang, checkinLabelKeys[report.condition])}`),
        h('span', {}, checkinTimestamp(report.observedAt)),
        h('span', { class: 'checkin-unverified' }, t(state.lang, 'checkinUnverified')))));
      $('#checkin-feed-empty').hidden = items.length > 0;
      $('#checkin-clear').hidden = items.length === 0;
      if (discarded > 0) {
        $('#checkin-status').textContent = `${discarded} expired or invalid report${discarded === 1 ? '' : 's'} removed from this device.`;
      }
    } catch (error) {
      feed.replaceChildren();
      $('#checkin-feed-empty').hidden = false;
      $('#checkin-clear').hidden = true;
      $('#checkin-status').textContent = error.message;
    }
  }

  function renderImport() {
    if (!pendingCheckin) return;
    $('#checkin-import').hidden = false;
    $('#checkin-import-copy').textContent =
      `${pendingCheckin.place}: ${t(state.lang, checkinLabelKeys[pendingCheckin.condition])}, ${checkinTimestamp(pendingCheckin.observedAt)}. ${t(state.lang, 'checkinUnverified')}.`;
  }

  function clearHash() {
    if (location.hash.startsWith('#community-checkin=')) {
      history.replaceState(null, '', `${location.pathname}${location.search}`);
    }
  }

  function init() {
    const consent = $('#checkin-consent');
    const createButton = $('#checkin-create');
    createButton.disabled = !consent.checked;
    consent.addEventListener('change', () => { createButton.disabled = !consent.checked; });

    try {
      pendingCheckin = checkinFromHash(location.hash);
      if (pendingCheckin) renderImport();
    } catch (error) {
      $('#checkin-import').hidden = false;
      $('#checkin-import-copy').textContent = error.message;
      $('#checkin-import-save').hidden = true;
    }

    $('#checkin-form').addEventListener('submit', (event) => {
      event.preventDefault();
      if (!consent.checked || !state.cond) return;
      try {
        const report = createCheckin({
          place: state.cond.place,
          condition: $('#checkin-condition').value,
        });
        const link = checkinShareUrl(report, location.origin, location.pathname);
        $('#checkin-link').value = link;
        $('#checkin-share-output').hidden = false;
        try {
          saveCheckin(report, 'created', window.localStorage);
          $('#checkin-status').textContent = t(state.lang, 'checkinCreated');
        } catch {
          $('#checkin-status').textContent = t(state.lang, 'checkinStorageError');
        }
        renderFeed();
        $('#checkin-link').focus();
      } catch (error) {
        $('#checkin-status').textContent = error.message;
      }
    });

    $('#checkin-share').addEventListener('click', async () => {
      const url = $('#checkin-link').value;
      if (!url) return;
      try {
        if (navigator.share) {
          await navigator.share({ title: t(state.lang, 'checkinTitle'), text: t(state.lang, 'checkinUnverified'), url });
        } else {
          await navigator.clipboard.writeText(url);
          $('#checkin-status').textContent = t(state.lang, 'checkinCopied');
        }
      } catch (error) {
        if (error.name === 'AbortError') return;
        $('#checkin-status').textContent = t(state.lang, 'checkinShareManual');
      }
    });

    $('#checkin-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('#checkin-link').value);
        $('#checkin-status').textContent = t(state.lang, 'checkinCopied');
      } catch {
        $('#checkin-link').focus();
        $('#checkin-link').select();
        $('#checkin-status').textContent = t(state.lang, 'checkinShareManual');
      }
    });

    $('#checkin-clear').addEventListener('click', () => {
      try {
        clearCheckins(window.localStorage);
        $('#checkin-status').textContent = t(state.lang, 'checkinCleared');
        renderFeed();
      } catch (error) {
        $('#checkin-status').textContent = error.message;
      }
    });

    $('#checkin-import-save').addEventListener('click', () => {
      if (!pendingCheckin) return;
      try {
        saveCheckin(pendingCheckin, 'imported', window.localStorage);
        pendingCheckin = null;
        $('#checkin-import').hidden = true;
        clearHash();
        renderFeed();
        $('#checkin-import-status').textContent = t(state.lang, 'checkinSaved');
        $('#checkin-import').hidden = false;
        $('#checkin-import-save').hidden = true;
        $('#checkin-import-dismiss').textContent = t(state.lang, 'checkinDismiss');
      } catch (error) {
        $('#checkin-import-status').textContent = error.message;
      }
    });

    $('#checkin-import-dismiss').addEventListener('click', () => {
      pendingCheckin = null;
      clearHash();
      $('#checkin-import').hidden = true;
    });

    renderFeed();
  }

  return {
    init,
    render() {
      renderImport();
      renderFeed();
    },
  };
}
