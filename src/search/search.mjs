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
    this.control = registry.get('CONTROL');
    this.#unsubscribeNavigation = this.control.subscribeNavigation(this.observeNavigation.bind(this), 'SEARCH');
  }

  disconnect() { this.#unsubscribeNavigation?.(); }

  init() {
    const query = offer('SEARCH', 'QUERY');
    const open = navigationOffer('SEARCH');
    this.commandOffers.publish(context=>context==='SEARCH'?[open,query]:[open]);
  }

  async execute(action, text) {
    if (action !== 'QUERY' || typeof text !== 'string' || !text.trim()) return rejected('Введите запрос');
    this.cancel();
    const request = new AbortController();
    this.#request = request;
    const query = text.trim();
    try {
      const page = await this.net.request('SEARCH', 'query', query, request.signal);
      if (request !== this.#request) return rejected('Запрос заменён');
      this.control.batch(() => {
        this.feed.replace('SEARCH', page, { query });
        this.#query = query;
      });
      return { ...accepted, message: 'Найдено: ' + page.rows.length };
    } catch (error) {
      if (request.signal.aborted) return rejected('Запрос заменён');
      return rejected(error.message);
    } finally {if(this.#request===request)this.#request=undefined;}
  }

  observeNavigation(next,previous) {
    if(previous?.context==='SEARCH'&&next.context!=='SEARCH')this.cancel();
  }

  cancel() { this.#request?.abort(); this.#request = undefined; }
  lifecycle(visible) { if (!visible) this.cancel(); }
  recover() { this.cancel(); this.init(); }
  dispose() { this.cancel(); }
}
