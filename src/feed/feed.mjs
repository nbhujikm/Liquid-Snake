import { accepted, offer, rejected } from '../infrastructure/runtime.mjs';

const roots = ['HOME', 'SUBSCRIPTIONS', 'SHORTS'];
const navigation = Object.fromEntries(['PIP', 'EXPAND'].map(a => [a, offer('PLAYER', a, 'FEED')]));

export class Feed {
  #collections = new Map();
  #metadata = new Map();
  #channels = new Map();
  #channelSections = new Map();
  #channelRoutes = new Map();
  #watch = null;
  #confirmedWatch = null;
  #mediaKind = null;
  #pending = null;
  #search = null;
  #serial = 0;

  constructor(net, control, report = () => {}) {
    this.net = net;
    this.control = control;
    this.report = report;
  }

  #create(id, requestContext, permanent = false, parent = null) {
    const c = { id, requestContext: Object.freeze({ ...requestContext }), permanent, parent,
      entries: [], items: [], tabOffers: new Map(), channelOffers: new Map(), continuation: null, loadState: 'IDLE', request: null, error: null,
      more: offer(id, 'LOAD_MORE', 'FEED'), refresh: offer(id, 'REFRESH', 'FEED') };
    this.#collections.set(id, c);
    return c;
  }

  #resolve(context = this.control.context) {
    return context === 'WATCH' ? this.#watch : context === 'SEARCH' ? this.#search : this.#channelRoutes.get(context)?.id ?? context;
  }

  get activeContainer() {
    const id = this.#resolve();
    return this.#collections.has(id) ? id : null;
  }

  collection(id = this.activeContainer) {
    const c = this.#collections.get(id);
    return c ? { id: c.id, permanent: c.permanent, parent: c.parent,
      requestContext: { ...c.requestContext }, contentIds: c.items.map(e => e.id),
      continuation: c.continuation, loadState: c.loadState, error: c.error } : null;
  }

  items(id = this.activeContainer) {
    return (this.#collections.get(id)?.items ?? []).map(row => ({...row}));
  }

  comments(id = this.activeContainer) {
    const state = this.#collections.get(id)?.comments;
    if (!state) return null;
    return { count: state.count, preview: state.preview && {...state.preview},
      open: state.open, rows: state.rows.map(row => ({...row})),
      continuation: state.continuation, loadState: state.loadState, error: state.error };
  }

  snapshot() {
    return { activeContainer: this.activeContainer, watchContainer: this.#watch,
      containers: [...this.#collections.keys()].map(id => this.collection(id)) };
  }

  metadata(id) { return this.#metadata.get(id); }
  channelInfo(id) {
    const data = this.#channels.get(id);
    return data ? {...data} : null;
  }
  channel(id = this.activeContainer) {
    const c = this.#collections.get(id);
    if (!c || (c.requestContext.kind !== 'channel' && c.channelTabId == null)) return null;
    const info = this.#channelSections.get(c.channelId ?? c.requestContext.channelId);
    return {...this.channelInfo(c.channelId ?? c.requestContext.channelId), loadState:c.loadState, error:c.error,
      sections: (info?.sections ?? []).map(({id,label})=>({id,label})),
      activeSection: c.channelTabId ?? info?.defaultSection,
      items: c.items.filter(row => !['video','short'].includes(row.kind)).map(row=>({...row}))};

  }

  async init() {
    this.dispose();
    for (const id of roots) this.#create(id, { kind: id.toLowerCase() }, true);
    this.#publish();
    const c = this.#collections.get(this.activeContainer);
    if (c) await this.#load(c);
  }

  dispose() {
    this.#pending = null;
    for (const c of this.#collections.values()) { c.request?.abort(); c.comments?.request?.abort(); }
    while (this.control.context === 'WATCH' || this.#channelRoutes.has(this.control.context)) this.control.back();
    this.#channelRoutes.clear();
    this.#channels.clear();
    this.#channelSections.clear();
    this.#collections.clear();
    this.#metadata.clear();
    this.#watch = this.#confirmedWatch = this.#search = this.#mediaKind = null;
    if (this.control.context === 'WATCH') this.control.back();
    this.#publish();
  }

  #publish() {
    this.control.publish('FEED', context => {
      const c = this.#collections.get(this.#resolve(context));
      const commands = c ? [...c.entries, ...c.channelOffers.values()] : [];
      const route = this.#channelRoutes.get(context);
      if (route) {
        commands.push(route.back);
        const info = this.#channelSections.get(route.channelId);
        if (c && info) {
          const active = c.channelTabId ?? info.defaultSection;
          for (const section of info.sections) {
            if (section.id !== active) {
              if (!c.tabOffers.has(section.id)) c.tabOffers.set(section.id,Object.freeze({group:c.id,action:'SELECT_CHANNEL_TAB',target:'FEED',contentId:section.id}));
              commands.push(c.tabOffers.get(section.id));
            }
          }
        }
      }
      if (c && c.requestContext.kind !== 'search') {
        if (c.loadState !== 'LOADING' && c.continuation !== null) commands.push(c.more);
        if (c.loadState !== 'LOADING') commands.push(c.refresh);
      }
      if (context === 'WATCH' && c?.id === this.#confirmedWatch && !this.#pending && this.#mediaKind === 'video' && c.comments) {
        const state = c.comments;
        if (state.open) {
          commands.push(state.close);
          if (state.loadState === 'ERROR') commands.push(state.retry);
          else if (state.loadState === 'READY' && state.continuation !== null) commands.push(state.more);
        } else commands.push(state.show);
      }
      if (this.#watch && context === 'WATCH') commands.push(navigation.PIP);
      else if (this.#confirmedWatch && this.#mediaKind === 'video' && !this.#pending) commands.push(navigation.EXPAND);
      return commands;
    });
  }

  #setRows(c, rows, append) {
    const entries = append ? [...c.entries] : [];
    const items = append ? [...c.items] : [];
    const seen = new Set(items.map(e => e.id));
    for (const row of rows) {
      this.#metadata.set(row.id, Object.freeze({ ...row }));
      if (row.channelId && row.channelName) this.#channels.set(row.channelId, {...this.#channels.get(row.channelId), id: row.channelId, name: row.channelName});
      if (!seen.has(row.id)) {
        items.push(Object.freeze({...row}));
        const kind = row.kind ?? (c.requestContext.kind === 'shorts' ? 'short' : 'video');
        if (kind === 'video' || kind === 'short') entries.push(Object.freeze({ group: c.id, action: 'PLAY', contentId: row.id,
          recipients: Object.freeze([
            Object.freeze({ target: 'FEED', parameters: Object.freeze({ contentId: row.id, kind,
              collectionContext: row.collectionContext ?? null }) }),
            Object.freeze({ target: 'MEDIA', parameters: Object.freeze({ contentId: row.id, kind,
              playbackContext: row.playbackContext ?? null }) })
          ]) }));
        seen.add(row.id);
      }
    }
    c.entries = entries;
    c.items = items;
    this.#updateChannelOffers(c);
    const retained = new Set([...this.#collections.values()].flatMap(x => x.items.map(e => e.id)));
    for (const x of this.#collections.values()) if (x.requestContext.kind === 'watch') retained.add(x.requestContext.contentId);
    for (const id of this.#metadata.keys()) if (!retained.has(id)) this.#metadata.delete(id);
  }

  #updateChannelOffers(c) {
    const ids = new Set([...c.entries.map(e => this.#metadata.get(e.contentId)?.channelId),
      this.#metadata.get(c.requestContext.contentId)?.channelId].filter(Boolean));
    ids.delete(c.requestContext.channelId);
    c.channelOffers = new Map([...ids].map(id => [id, c.channelOffers.get(id) ??
      Object.freeze({group: c.id, action: 'OPEN_CHANNEL', target: 'FEED', contentId: id})]));
  }

  async #load(c, append = false) {
    if (append && (c.request || c.continuation === null)) return rejected('No continuation available');
    c.request?.abort();
    const request = new AbortController();
    c.request = request;
    c.loadState = 'LOADING';
    c.error = null;
    this.#publish();
    try {
      const response = await this.net.request('FEED', append ? 'continuation' : 'collection',
        { context: c.requestContext, ...(append ? { continuation: c.continuation } : {}) }, request.signal);
      if (c.request !== request || this.#collections.get(c.id) !== c) return rejected('Obsolete collection response');
      if (!Array.isArray(response?.rows) || !('continuation' in response)) throw new Error('Invalid collection response');
      this.#setRows(c, response.rows, append);
      if (c.requestContext.kind === 'channel' && !append && response.channel?.id === c.requestContext.channelId) {
        this.#channels.set(response.channel.id, {...response.channel});
        if (Array.isArray(response.sections)) this.#setChannelSections(c, response);
      }
      if (!append && c.requestContext.kind === 'watch' && response.comments) {
        const data = response.comments;
        if (!c.comments && data.requestContext && data.count > 0) {
          c.comments = { count: data.count, preview: data.preview, requestContext: Object.freeze({...data.requestContext}),
            open: false, rows: [], continuation: null, loadState: 'IDLE', request: null, error: null,
            show: offer(c.id, 'OPEN_COMMENTS', 'FEED'), close: offer(c.id, 'CLOSE_COMMENTS', 'FEED'),
            more: offer(c.id, 'LOAD_MORE_COMMENTS', 'FEED'), retry: offer(c.id, 'RETRY_COMMENTS', 'FEED') };
        } else if (c.comments) {
          c.comments.count = data.count;
          c.comments.preview = data.preview;
        }
      }
      c.continuation = response.continuation ?? null;
      c.loadState = 'READY';
      return accepted;
    } catch (error) {
      if (c.request !== request || request.signal.aborted || this.#collections.get(c.id) !== c)
        return rejected('Obsolete collection request');
      c.loadState = 'ERROR';
      c.error = error.message;
      this.report('FEED', error);
      return rejected(error.message);
    } finally {
      if (c.request === request && this.#collections.get(c.id) === c) {
        c.request = null;
        this.#publish();
      }
    }
  }

  #setChannelSections(c, response) {
    const channelId = c.requestContext.channelId;
    const sections = response.sections.filter(tab => typeof tab.id === 'string' && typeof tab.label === 'string' &&
      tab.requestContext && tab.requestContext.channelId === channelId);
    const defaultSection = response.defaultSection;
    if (!sections.some(tab=>tab.id===defaultSection) || new Set(sections.map(tab=>tab.id)).size!==sections.length)
      throw Error('Invalid channel sections');
    const previous = this.#channelSections.get(channelId);
    this.#channelSections.set(channelId,{sections:sections.map(tab=>({...tab,requestContext:Object.freeze({...tab.requestContext})})),defaultSection});
    // A refresh can withdraw a section or replace its opaque request context.
    for (const tab of previous?.sections ?? []) {
      if (tab.id===previous.defaultSection) continue;
      const next=sections.find(t=>t.id===tab.id);
      if (next && next.id!==defaultSection && JSON.stringify(next.requestContext)===JSON.stringify(tab.requestContext)) continue;
      for (const collection of this.#collections.values()) if ((collection.channelId ?? collection.requestContext.channelId)===channelId) collection.tabOffers.delete(tab.id);
      const id=c.id+':TAB:'+tab.id;
      this.#collections.get(id)?.request?.abort();
      this.#collections.delete(id);
      for (const route of this.#channelRoutes.values()) if (route.id===id) route.id=c.id;
    }
  }

  #selectChannelTab(c, tabId) {
    const route = this.#channelRoutes.get(this.control.context);
    const info = route && this.#channelSections.get(route.channelId);
    const tab = info?.sections.find(t=>t.id===tabId);
    if (!tab || !c.tabOffers.has(tabId)) return rejected('Channel tab unavailable');
    const base = 'CHANNEL:'+route.channelId;
    const id = tabId===info.defaultSection ? base : base+':TAB:'+tabId;
    if (route.id===id) return rejected('Channel tab already active');
    if (!this.#collections.has(id)) {
      const child=this.#create(id,tab.requestContext,false,base);
      child.channelId=route.channelId;
      child.channelTabId=tab.id;
    }
    route.id=id;
    return this.ensureActive();
  }

  async #loadComments(c, append = false) {
    const state = c.comments;
    if (!state || state.request || (append && state.continuation === null)) return rejected('Comments request unavailable');
    const request = new AbortController();
    state.request = request;
    state.loadState = 'LOADING';
    state.error = null;
    this.#publish();
    try {
      const response = await this.net.request('FEED', append ? 'continuation' : 'collection',
        {context: state.requestContext, ...(append ? {continuation: state.continuation} : {})}, request.signal);
      if (state.request !== request || this.#collections.get(c.id) !== c) return rejected('Obsolete comments response');
      if (!Array.isArray(response?.rows) || !('continuation' in response)) throw new Error('Invalid comments response');
      const rows = append ? [...state.rows] : [];
      const ids = new Set(rows.map(row => row.id));
      for (const row of response.rows) if (!ids.has(row.id)) { rows.push(Object.freeze({...row})); ids.add(row.id); }
      state.rows = rows;
      state.continuation = response.continuation ?? null;
      state.loadState = 'READY';
      return accepted;
    } catch (error) {
      if (state.request !== request || request.signal.aborted || this.#collections.get(c.id) !== c) return rejected('Obsolete comments request');
      state.loadState = 'ERROR';
      state.error = error.message;
      state.retryAppend = append;
      this.report('FEED', error);
      return rejected(error.message);
    } finally {
      if (state.request === request && this.#collections.get(c.id) === c) {
        state.request = null;
        this.#publish();
      }
    }
  }

  #closeComments() {
    const state = this.#collections.get(this.#watch)?.comments;
    if (state) state.open = false;
  }

  // Called after a navigation transition; cached collections are never refreshed on return.
  ensureActive() {
    if (this.control.context !== 'WATCH') this.#closeComments();
    const c = this.#collections.get(this.activeContainer);
    if (c?.loadState === 'IDLE' && c.requestContext.kind !== 'search') return this.#load(c);
    this.#publish();
    return Promise.resolve(accepted);
  }

  replace(context, rows, requestContext = {}) {
    if (context !== 'SEARCH') throw new Error('Only SEARCH may supply a result collection');
    const id = 'SEARCH:' + ++this.#serial;
    const c = this.#create(id, { kind: 'search', ...requestContext });
    this.#search = id;
    this.#setRows(c, rows, false);
    c.loadState = 'READY';
    this.#publish();
  }

  async execute(action, value, command, dispatch) {
    const c = this.#collections.get(this.activeContainer);
    if (action === 'PIP') return this.minimize();
    if (action === 'EXPAND') return this.expand();
    if (action === 'BACK' && this.#channelRoutes.has(this.control.context)) return this.#backChannel();
    if (!c || command?.group !== c.id) return rejected('Inactive collection');
    if (action === 'SELECT_CHANNEL_TAB') return this.#selectChannelTab(c,value);
    if (action === 'OPEN_CHANNEL') {
      if (!c.channelOffers.has(value)) return rejected('Channel unavailable');
      return this.#openChannel(c, value);
    }
    if (['OPEN_COMMENTS','CLOSE_COMMENTS','LOAD_MORE_COMMENTS','RETRY_COMMENTS'].includes(action)) {
      const state = c.comments;
      if (!state || this.control.context !== 'WATCH' || c.id !== this.#confirmedWatch || this.#pending || this.#mediaKind !== 'video')
        return rejected('Comments unavailable');
      if (action === 'OPEN_COMMENTS' && !state.open) {
        state.open = true;
        this.#publish();
        return state.loadState === 'IDLE' ? this.#loadComments(c) : accepted;
      }
      if (!state.open) return rejected('Comments closed');
      if (action === 'CLOSE_COMMENTS') { state.open = false; this.#publish(); return accepted; }
      if (action === 'LOAD_MORE_COMMENTS' && state.loadState === 'READY') return this.#loadComments(c, true);
      if (action === 'RETRY_COMMENTS' && state.loadState === 'ERROR') return this.#loadComments(c, state.retryAppend);
      return rejected('Comments action unavailable');
    }
    if (action === 'LOAD_MORE') return this.#load(c, true);
    if (action === 'REFRESH' && c.requestContext.kind !== 'search') return this.#load(c);
    if (action !== 'PLAY') return rejected('Unknown FEED action');
    const entry = c.entries.find(e => e.contentId === value?.contentId);
    if (!entry || !dispatch) return rejected('Unknown collection item');
    return this.#play(c, value, dispatch);
  }

  #openChannel(source, channelId) {
    // A channel collection is cached by author ID; a route has its own return context.
    const id = 'CHANNEL:' + channelId;
    const channel = this.#collections.get(id) ?? this.#create(id, {kind: 'channel', channelId});
    const fromWatch = this.control.context === 'WATCH';
    const routeId = id + ':' + ++this.#serial;
    const route = {id, channelId, returnWatch: fromWatch ? this.#watch : null,
      watchParent: fromWatch ? source.parent : null, back: offer('NAV', 'BACK', 'FEED')};
    this.#channelRoutes.set(routeId, route);
    if (!this.control.push(routeId, {dismissModal: fromWatch})) {
      this.#channelRoutes.delete(routeId);
      return rejected('Channel navigation unavailable');
    }
    if (fromWatch) this.#closeComments();
    return this.ensureActive();
  }

  #backChannel() {
    const key = this.control.context;
    const route = this.#channelRoutes.get(key);
    if (!route) return rejected('Channel route unavailable');
    const restore = route.returnWatch && route.returnWatch === this.#confirmedWatch &&
      this.#mediaKind === 'video' && !this.#pending;
    if (restore) {
      const watch = this.#collections.get(route.returnWatch);
      if (watch) watch.parent = route.watchParent;
    }
    if (!this.control.back({restoreModal: restore ? 'WATCH' : null})) return rejected('Cannot return');
    this.#channelRoutes.delete(key);
    return this.ensureActive();
  }

  #play(source, value, dispatch) {
    this.#closeComments();
    const fromWatch = source.requestContext.kind === 'watch';
    this.#pending = { dispatch, fromWatch, kind: value.kind };
    if (value.kind === 'short') {
      if (this.control.context === 'WATCH') this.control.back();
      this.#publish();
      return Promise.resolve(accepted);
    }
    const id = 'WATCH:' + value.contentId + ':' + ++this.#serial;
    const watch = this.#create(id, { kind: 'watch', contentId: value.contentId,
      ...(value.collectionContext ? { providerContext: value.collectionContext } : {}) }, false,
      fromWatch ? source.parent : source.id);
    this.#updateChannelOffers(watch);
    this.#watch = id;
    this.#pending.watch = id;
    this.control.openModal('WATCH');
    this.#publish();
    return this.#load(watch);
  }

  // The composition layer reports the outcome of the independently dispatched PLAY.
  // No call to MEDIA or access to its private state is made by FEED.
  settlePlay(dispatch, result) {
    const pending = this.#pending;
    if (!pending || pending.dispatch !== dispatch) return;
    this.#pending = null;
    if (result.accepted) {
      this.#mediaKind = pending.kind;
      if (pending.kind === 'video') this.#confirmedWatch = pending.watch;
      this.#watch = this.#confirmedWatch;
    } else {
      this.#watch = this.#confirmedWatch;
      if (this.control.context === 'WATCH' && !(pending.fromWatch && this.#watch && this.#mediaKind === 'video'))
        this.control.back();
    }
    this.#publish();
  }

  minimize() {
    if (this.control.context !== 'WATCH') return rejected('No full player');
    this.#closeComments();
    return this.control.back() ? accepted : rejected('Cannot return');
  }

  expand() {
    const c = this.#collections.get(this.#confirmedWatch);
    if (!c || this.#mediaKind !== 'video' || this.#pending) return rejected('No matching video collection');
    this.#watch = c.id;
    c.parent = this.activeContainer;
    return this.control.openModal('WATCH') ? accepted : rejected('Already open');
  }

  onMediaStopped() {
    this.#closeComments();
    this.#pending = null;
    if (this.control.context === 'WATCH') this.control.back();
    this.#watch = this.#confirmedWatch = this.#mediaKind = null;
    this.#publish();
  }

  onMediaRestored() {
    this.#pending = null;
    this.#watch = this.#confirmedWatch;
    this.#mediaKind = 'video';
    this.#publish();
  }
}
