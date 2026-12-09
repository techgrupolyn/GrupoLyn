class TelegramUrgent extends HTMLElement {
  connectedCallback() {
    const link = document.createElement('a');
    link.href = '/telegram-inbox.html?priority=urgente';
    link.className = 'badge';
    const notice = document.createElement('span');
    notice.setAttribute('role', 'status');
    this.replaceChildren(link, notice);
    this.hidden = true;
    let session, allowed, waiting = false;
    const seen = new Set();
    const controller = new AbortController();
    const request = async (token, operation) => {
      const response = await fetch('/api/telegram/inbox', {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
        body: JSON.stringify({operation, data: {}})
      });
      if (!response.ok) throw Object.assign(new Error(), {status: response.status});
      return response.json();
    };
    const poll = async () => {
      const token = localStorage.getItem('ceo_token');
      if (token !== session) {
        session = token;
        allowed = undefined;
        seen.clear();
        this.hidden = true;
        notice.textContent = '';
      }
      if (!token || waiting || allowed === false || document.hidden) return;
      waiting = true;
      const current = () => !controller.signal.aborted && token === localStorage.getItem('ceo_token');
      try {
        if (allowed === undefined) {
          const access = await request(token, 'access');
          if (!current()) return;
          allowed = access.available === true;
        }
        if (!allowed) return;
        const result = await request(token, 'notifications');
        if (!current()) return;
        link.textContent = 'Urgentes de Telegram · ' + result.urgent;
        this.hidden = false;
        for (const item of result.notifications ?? []) {
          if (!seen.has(item.id)) notice.textContent = ' · ' + item.topic;
          seen.add(item.id);
        }
      } catch (error) {
        if (!current()) return;
        this.hidden = true;
        if ([401, 403].includes(error.status)) allowed = false;
      } finally { waiting = false; }
    };
    const timer = setInterval(poll, 15000);
    window.addEventListener('storage', poll);
    this.stop = () => { controller.abort(); clearInterval(timer); window.removeEventListener('storage', poll); };
    void poll();
  }
  disconnectedCallback() { this.stop?.(); }
}
customElements.define('lyn-telegram-urgent', TelegramUrgent);
