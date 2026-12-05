import { accepted, navigationOffer, offer, rejected } from '../infrastructure/runtime.mjs';

export class Search {
  #request;
  query = '';

  constructor(net, feed, publish) {
    this.net = net;
    this.feed = feed;
    this.publish = publish;
  }

  init() {
    const query = offer('SEARCH', 'QUERY');
    const open = navigationOffer('SEARCH', 'OPEN_CHILD');
    this.publish('SEARCH', (context, {atRoot}) => {
      if (context === 'SEARCH') return [query];
      return atRoot ? [open] : [];
    });
  }

  async execute(action, text) {
    if (action !== 'QUERY' || typeof text !== 'string' || !text.trim()) return rejected('Введите запрос');
    this.cancel();
    const request = new AbortController();
    this.#request = request;
    this.query = text.trim();
    try {
      const rows = await this.net.request('SEARCH', 'query', this.query, request.signal);
      if (request !== this.#request) return rejected('Запрос заменён');
      this.feed.replace('SEARCH', rows, { query: this.query });
      return { ...accepted, message: 'Найдено: ' + rows.length };
    } catch (error) {
      if (request.signal.aborted) return rejected('Запрос заменён');
      throw error;
    }
  }

  observeNavigation(next,previous) {
    if(previous?.context==='SEARCH'&&next.context!=='SEARCH')this.cancel();
  }

  cancel() { this.#request?.abort(); this.#request = undefined; }
  lifecycle(visible) { if (!visible) this.cancel(); }
  dispose() { this.cancel(); }
}
