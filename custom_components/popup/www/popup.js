// Popup overlay: renders a Lovelace card sent by the popup integration
// (popup.open / popup.close) on top of whatever dashboard is showing.
(function () {
    if (window.haPopup) return;
    const Z = 2147483000;
    const shown = { popup: null, toast: null };
    let opening = null; // the popup whose view or card is still loading
    const getHass = () => document.querySelector('home-assistant')?.hass;
    // Mount inside Home Assistant's element tree: card tap actions (hass-action)
    // and more-info requests are handled by ancestors there, not by <body>.
    const mount = () => document.querySelector('home-assistant')?.shadowRoot?.querySelector('home-assistant-main')?.shadowRoot || document.body;

    function remove(slot) {
        const item = shown[slot];
        if (!item) return;
        shown[slot] = null;
        clearInterval(item.pump);
        clearTimeout(item.timer);
        item.root.remove();
    }

    function close(id) {
        const matches = (item) => item && (!id || item.id === id);
        if (matches(opening)) opening = null;
        for (const slot in shown) if (matches(shown[slot])) remove(slot);
    }

    // Close this very element: does nothing once another popup has replaced it.
    function dismiss(root) {
        for (const slot in shown) if (shown[slot]?.root === root) remove(slot);
    }

    function show(slot, id, root, dismissable, timeout) {
        close(id);
        remove(slot);
        const item = shown[slot] = { id, root, dismissable };
        if (timeout) item.timer = setTimeout(() => dismiss(root), timeout * 1000);
        mount().appendChild(root);
        return item;
    }

    // "view": "/lovelace/keypad" -> that view's cards, resolved in the browser
    async function viewCard(view) {
        const [dashboard = 'lovelace', key = '0'] = String(view).split('/').filter(Boolean);
        const urlPath = dashboard === 'lovelace' ? null : dashboard;
        const cfg = await getHass().callWS({ type: 'lovelace/config', url_path: urlPath });
        const v = cfg.views?.find((x, i) => x.path === key || String(i) === key);
        if (!v) throw new Error(`view ${view} not found`);
        // A sections view shows only its sections, each under its own rules.
        const cards = v.type !== 'sections' ? v.cards || [] : (v.sections || []).map(
            ({ cards = [], visibility, disabled }) => ({ type: 'vertical-stack', cards, visibility, disabled }));
        return cards.length === 1 ? cards[0] : { type: 'vertical-stack', cards };
    }

    // message-only popup: a small banner at the bottom (a toast), above any popup
    function toast(id, message, timeout, dismissable) {
        const root = document.createElement('div');
        root.id = 'ha-popup-toast';
        root.style.cssText = `position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:${Z + 1};` +
            'background:var(--card-background-color,#222);color:var(--primary-text-color,#fff);' +
            'padding:14px 22px;border-radius:10px;font-size:18px;box-shadow:0 6px 24px rgba(0,0,0,.5);max-width:90vw;';
        root.textContent = message;
        if (dismissable) root.addEventListener('click', () => dismiss(root));
        show('toast', id, root, dismissable, timeout);
    }

    async function open(data) {
        const { id, card, view, message, title, dismissable = true, timeout, close_on_tap = false, width } = data || {};
        if (!id) return;
        if (!(card || view)) { if (message) toast(id, message, timeout || 5, dismissable); return; }
        const request = opening = { id };
        let config = card;
        try {
            if (!config) config = await viewCard(view);
            // render through hui-card, as Home Assistant's own views do: it is the
            // wrapper that performs a card's tap actions (hass-action)
            await window.loadCardHelpers();
        } catch (e) {
            console.warn('popup:', e);
            if (opening === request) opening = null;
            return;
        }
        if (opening !== request) return; // closed or replaced while loading
        opening = null;
        const el = document.createElement('hui-card');
        el.hass = getHass();
        el.config = config;
        el.load();

        const overlay = document.createElement('div');
        overlay.id = 'ha-popup-overlay';
        overlay.style.cssText =
            `position:fixed;inset:0;z-index:${Z};background:rgba(0,0,0,.6);` +
            'display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;';
        const box = document.createElement('div');
        box.style.cssText =
            'background:var(--card-background-color,#111);color:var(--primary-text-color);' +
            'border-radius:12px;max-height:96vh;width:100%;' +
            'overflow:auto;box-shadow:0 8px 32px rgba(0,0,0,.6);';
        if (width) box.style.maxWidth = width;
        if (title || dismissable) {
            const h = document.createElement('div');
            h.style.cssText = 'display:flex;align-items:center;padding:12px 8px 0 16px;min-height:24px;';
            const t = document.createElement('div');
            t.textContent = title || '';
            t.style.cssText = 'flex:1;font-size:20px;font-weight:500;';
            h.appendChild(t);
            if (dismissable) {
                const x = document.createElement('button');
                x.setAttribute('aria-label', 'Close');
                x.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>';
                x.style.cssText = 'flex:none;width:44px;height:44px;border:0;border-radius:50%;background:none;color:var(--secondary-text-color,#aaa);cursor:pointer;display:flex;align-items:center;justify-content:center;';
                x.addEventListener('click', (ev) => { ev.stopPropagation(); dismiss(overlay); });
                h.appendChild(x);
            }
            box.appendChild(h);
        }
        const body = document.createElement('div');
        body.style.cssText = 'padding:8px;';
        body.appendChild(el);
        box.appendChild(body);
        overlay.appendChild(box);
        if (dismissable) {
            // a drag that starts in the box and ends outside also clicks the overlay
            let pressedOutside = false;
            overlay.addEventListener('pointerdown', (ev) => { pressedOutside = ev.target === overlay; });
            overlay.addEventListener('click', (ev) => { if (pressedOutside && ev.target === overlay) dismiss(overlay); });
        }
        // close_on_tap: any tap inside the card closes the popup after the
        // tap's own action has fired (menus of one-shot buttons). Card action
        // handlers cancel touchend, so a touch tap sends "action" and no click.
        if (close_on_tap) {
            const closeSoon = () => setTimeout(() => dismiss(overlay), 150);
            body.addEventListener('click', closeSoon);
            body.addEventListener('action', closeSoon);
        }
        const item = show('popup', id, overlay, dismissable, timeout);
        item.pump = setInterval(() => { const h = getHass(); if (h) el.hass = h; }, 250);
    }

    // On window, after the page's own handlers: a dialog or menu open above the
    // popup takes Escape first. A native dialog closes only after this handler.
    window.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape' || ev.defaultPrevented) return;
        if (ev.composedPath().some((node) => node.localName === 'dialog')) return;
        const top = [shown.toast, shown.popup].find((item) => item?.dismissable);
        if (top) { ev.preventDefault(); dismiss(top.root); }
    });

    function receive(msg) {
        if (msg?.event_type === 'popup_open') open(msg.data);
        else if (msg?.event_type === 'popup_close') close(msg.data?.id);
    }

    // The connection's own resubscribe gives up when Home Assistant answers
    // before this integration is set up, so subscribe here on every connect.
    let retry = null;
    function subscribe(conn, delay = 2) {
        clearTimeout(retry);
        conn.subscribeMessage(receive, { type: 'popup/subscribe' }, { resubscribe: false }).catch((e) => {
            console.warn('popup: subscribe failed', e);
            retry = setTimeout(() => { if (conn.connected) subscribe(conn, Math.min(delay * 2, 60)); }, delay * 1000);
        });
    }

    async function connect() {
        while (!getHass()?.connection) await new Promise((r) => setTimeout(r, 500));
        const conn = getHass().connection;
        conn.addEventListener('ready', () => subscribe(conn));
        if (conn.connected) subscribe(conn);
    }
    connect();
    window.haPopup = { open, close };

    // LOCAL open from a dashboard tap action (this browser only):
    //   tap_action: { action: fire-dom-event, popup: { id: x, card: {...}, title: ... } }
    //   tap_action: { action: fire-dom-event, popup: close }
    window.addEventListener('ll-custom', (ev) => {
        const cfg = ev.detail?.popup;
        if (!cfg) return;
        if (cfg === 'close' || cfg.action === 'close') close(cfg.id);
        else open({ ...cfg, id: cfg.id || 'local' });
    });
})();
