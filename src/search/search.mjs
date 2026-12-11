import { CommandOffers, accepted, navigationOffer, offer, rejected } from '../infrastructure/runtime.mjs';

export class Search {
  #request;
  #query = '';
  get query(){return this.#query;}

  commandOffers = new CommandOffers();
  #unsubscribeNavigation;

  connect(registry) {
    this.net = registry.get('NET');
    this.feed = registry.get('FEED');
    this.#unsubscribeNavigation = registry.get('CONTROL').subscribeNavigation(this.observeNavigation.bind(this), 'SEARCH');
  }

  disconnect() { this.#unsubscribeNavigation?.(); }

  init() {
    const query = offer('SEARCH', 'QUERY');
    const open = navigationOffer('SEARCH', 'OPEN_CHILD',{allowRootSwitch:true});
    this.commandOffers.publish((context, {atRoot}) => {
      if (context === 'SEARCH') return [query];
      return atRoot ? [open] : [];
    });
  }

  async execute(action, text) {
    if (action !== 'QUERY' || typeof text !== 'string' || !text.trim()) return rejected('Введите запрос');
    this.cancel();
    const request = new AbortController();
    this.#request = request;
    this.#query = text.trim();
    try {
      const page = await this.net.request('SEARCH', 'query', this.query, request.signal);
      if (request !== this.#request) return rejected('Запрос заменён');
      this.feed.replace('SEARCH', page, { query: this.query });
      return { ...accepted, message: 'Найдено: ' + page.rows.length };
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
