import {accepted,offer,rejected,immutableData,freezeData} from '../infrastructure/runtime.mjs';

function identifier(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('Expected a non-empty identifier');
  }
  return value;
}

// Targets own the final applicability check. Providers own availability.
export class NavigationControl {
  #path;
  #modal = null;
  #rootSwitchChild = null;
  #targets;
  #providers = new Map();
  #listeners = new Map();
  #navigationListeners = new Map();
  #views=new Map();
  #returns=new Map();
  #modalReturn=null;
  #revision=0;
  #navigationTask=Promise.resolve(accepted);
  #batchDepth=0;
  #dirty=false;
  #visitedRoots = new Set();


  constructor(root, targets = new Map(), report = () => {}) {
    this.report = report;
    this.#path = [identifier(root)];
    this.#visitedRoots.add(root);
    this.#targets = new Map(targets);
  }

  #discovered = new Set();
  #subscriptions = [];

  connect(registry) {
    const supervisor = registry.get('SUPERVISOR');
    this.report = supervisor.report.bind(supervisor);
    for (const [address, block] of registry.entries()) {
      if (typeof block.execute !== 'function') continue;
      this.bindTarget(address, async (...args) => {
        try { return await block.execute(...args); }
        catch (error) {
          this.report(address, error);
          return rejected(error.message);
        }
      });
      this.#discovered.add(address);
    }
    for (const [address, block] of registry.entries()) {
      if (block.commandOffers) this.#subscriptions.push(
        block.commandOffers.subscribe(source => this.publish(address, source)));
    }
  }

  init() { this.publishBack(); }

  recover() { throw new Error('Требуется перезапуск приложения'); }

  disconnect() {
    for (const unsubscribe of this.#subscriptions.splice(0)) unsubscribe();
    for (const address of this.#discovered) this.#targets.delete(address);
    this.#discovered.clear();
    this.#providers.clear();
  }

  bindTarget(name, execute) {
    identifier(name);
    if (this.#targets.has(name) || typeof execute !== 'function') throw new Error('Invalid command target: ' + name);
    this.#targets.set(name, execute);
  }

  get globalContext() { return this.#path.at(-1); }

  get context() {
    return this.#modal ?? this.#path.at(-1);
  }

  snapshot() {
    const commandsByProvider = new Map();
    for (const [provider, { commands }] of this.#providers) {
      commandsByProvider.set(provider, [...commands.values()]);
    }
    return {
      root: this.#path[0],
      context: this.context,
      canGoBack: this.#modal !== null || this.#path.length > 1,
      commandsByProvider,
      commands: [...commandsByProvider.values()].flat(),
    };
  }

  subscribe(onChange, owner = 'CONTROL') {
    this.#listeners.set(onChange, owner);
    return () => this.#listeners.delete(onChange);
  }

  navigationSnapshot() {
    return Object.freeze({context:this.context,globalContext:this.globalContext,
      path:Object.freeze([...this.#path]),modal:this.#modal,
      scope:JSON.stringify([this.context,this.#views.get(this.context)??this.context]),
      revision:this.#revision});
  }

  subscribeNavigation(listener, owner = 'CONTROL') {
    this.#navigationListeners.set(listener, owner);
    return ()=>this.#navigationListeners.delete(listener);
  }

  navigationSettled(){return this.#navigationTask;}

  batch(work) {
    this.#batchDepth++;
    try{return work();}
    finally{
      if(--this.#batchDepth===0&&this.#dirty){this.#dirty=false;this.#notify();}
    }
  }

  // Only navigation mutations notify navigation observers, not command publication.
  #navigationChanged(previous) {
    const revision=++this.#revision,next=this.navigationSnapshot();
    const tasks=[];
    for (const [listener, owner] of this.#navigationListeners) {
      const notify = async () => {
        try { return await listener(next, previous); }
        catch (error) { this.report(owner, error); return rejected(error.message); }
      };
      tasks.push(notify());
    }
    const task=Promise.all(tasks).then(results=>results.find(r=>r?.accepted===false)??accepted,
      error=>rejected(error.message));
    if(this.#revision===revision)this.#navigationTask=task;
    this.#notify();
    return true;
  }

  setViewKey(key) {
    identifier(key);
    const previous=this.navigationSnapshot();
    if((this.#views.get(this.context)??this.context)===key)return false;
    this.#views.set(this.context,key);
    return this.batch(()=>this.#navigationChanged(previous));
  }

  publishBack() {
    const back = offer('NAV', 'BACK', 'CONTROL');
    this.publish('CONTROL', (_context, {atRoot}) => atRoot ? [] : [back]);
  }

  #canSelectRoot(path=this.#path,modal=this.#modal,child=this.#rootSwitchChild) {
    return modal===null&&(path.length===1||path.length===2&&path[1]===child);
  }

  async execute(action, parameters) {
    let moved;
    if (action === 'BACK') moved = this.back();
    else if (action === 'SELECT_ROOT' && this.#canSelectRoot()) moved = this.selectRoot(parameters.context);
    else if (action === 'OPEN_CHILD' && this.#modal===null && this.#path.length===1) moved = this.push(parameters.context,{allowRootSwitch:parameters.allowRootSwitch===true});
    else if (action === 'SELECT_ROOT'||action==='OPEN_CHILD') return rejected('Navigation unavailable');
    else return rejected('Unknown navigation action');
    if(!moved)return rejected('Navigation unavailable');
    await this.navigationSettled();
    return accepted;
  }

  selectRoot(root) {
    identifier(root);
    if (this.#modal !== null) return false;
    if (this.#path.length === 1 && this.context === root) return false;
    const moved=this.#move([root],null);
    if(moved){
      this.#returns.clear();this.#modalReturn=null;
      this.#visitedRoots.add(root);
      for(const key of this.#views.keys())if(!this.#visitedRoots.has(key))this.#views.delete(key);
    }
    return moved;
  }

  push(context,{dismissModal=false,viewKey=null,returnModal=null,allowRootSwitch=false}={}) {
    if(this.#modal!==null&&!dismissModal)return false;
    identifier(context);
    if(viewKey!==null)this.#views.set(context,identifier(viewKey));
    const previousModal=this.#modal;
    if(previousModal&&returnModal)this.#returns.set(context,{context:previousModal,available:returnModal});
    const child=this.#path.length===1?(allowRootSwitch?context:null):this.#rootSwitchChild;
    const moved=this.#move([...this.#path,context],null,child);
    if(moved)this.#modalReturn=null;
    return moved;
  }

  openModal(context,{viewKey=null,returnModal=null}={}) {
    if(this.#modal===identifier(context))return false;
    if(viewKey!==null)this.#views.set(context,identifier(viewKey));
    const previous=this.#modal;
    this.#modalReturn=previous&&returnModal?{context:previous,available:returnModal}:null;
    return this.#move(this.#path,context);
  }

  back({restoreModal=undefined}={}) {
    if(this.#modal!==null){
      const saved=this.#modalReturn;
      this.#modalReturn=null;
      const next=restoreModal===undefined?(saved?.available()?saved.context:null):restoreModal;
      return this.#move(this.#path,next===null?null:identifier(next));
    }
    if(this.#path.length===1)return false;
    const key=this.globalContext,saved=this.#returns.get(key);
    const next=restoreModal===undefined?(saved?.available()?saved.context:null):restoreModal;
    const moved=this.#move(this.#path.slice(0,-1),next===null?null:identifier(next));
    if(moved){this.#returns.delete(key);this.#views.delete(key);}
    return moved;
  }

  dismissModal(context) {
    return this.#modal===context?this.back({restoreModal:null}):false;
  }

  // A fixed set lasts until the next publication. A section-aware provider
  // supplies a pure selector that returns its current offers for the context.
  publish(provider, offers) {
    identifier(provider);
    const source = typeof offers === 'function' ? offers : freezeData([...offers]);
    const previous = this.#providers.get(provider)?.commands;
    const commands = this.#read(provider, source, this.context, previous);
    this.#providers.set(provider, { source, commands });
    this.#notify();
  }

  activate(command, parameters) {
    const commands = this.#providers.get(command?.provider)?.commands;
    const selected = commands && [...commands].find(([, current]) => current === command);
    if (!selected) {
      return { accepted: false, reason: 'unavailable' };
    }
    if (command.recipients) {
      const [offer] = selected;
      const dispatch = Object.freeze({});
      const deliver = async () => {
        const replies = new Map();
        const deliveries = new Map();
        for (const recipient of command.recipients) {
          const send = async () => {
            let result;
            try {
              result = await this.#targets.get(recipient.target)(
                recipient.action ?? command.action, recipient.parameters, command, dispatch);
            } catch (error) { result = rejected(error.message); }
            replies.set(recipient.target, result);
            return result;
          };
          deliveries.set(recipient.target, send());
        }
        let outcome;
        if (command.resultTarget) {
          outcome = await deliveries.get(command.resultTarget);
        } else {
          const results = await Promise.all(deliveries.values());
          outcome = results.find(result => !result.accepted) ?? accepted;
        }
        return {...outcome, results: Object.fromEntries(replies)};
      };
      try {
        const ready = offer.prepare?.(command, dispatch);
        return ready?.then ? ready.then(deliver, error => rejected(error.message)) : deliver();
      } catch (error) { return rejected(error.message); }
    }
    return this.#targets.get(command.target)(command.action, command.contentId ?? parameters, command);
  }

  #read(provider, source, context, previous, atRoot = this.#modal === null && this.#path.length === 1, canSelectRoot=this.#canSelectRoot()) {
    const offers = typeof source === 'function' ? source(context, {atRoot,canSelectRoot}) : source;
    const commands = new Map();
    for (const offer of offers) {
      freezeData(offer);
      const group = identifier(offer.group);
      const action = identifier(offer.action);
      let delivery;
      if (offer.recipients) {
        if (!Array.isArray(offer.recipients) || !offer.recipients.length) throw new TypeError('Empty recipients');
        const recipients = offer.recipients.map(r => {
          const target = identifier(r.target);
          if (typeof this.#targets.get(target) !== 'function') throw new TypeError('Unknown command target: ' + target);
          return Object.freeze({ target, ...(r.action ? {action: identifier(r.action)} : {}), parameters: immutableData({...r.parameters}) });
        });
        if (new Set(recipients.map(r => r.target)).size !== recipients.length) throw new TypeError('Duplicate recipient');
        delivery = { recipients: Object.freeze(recipients) };
        if (offer.resultTarget !== undefined) {
          if (!recipients.some(r => r.target === offer.resultTarget)) throw new TypeError('Unknown result target');
          delivery.resultTarget = offer.resultTarget;
        }
      } else {
        const target = identifier(offer.target);
        if (typeof this.#targets.get(target) !== 'function') throw new TypeError('Unknown command target: ' + target);
        delivery = { target };
      }
      const old = previous?.get(offer);
      const unchanged = old && old.group === group && old.action === action &&
        old.resultTarget === delivery.resultTarget && old.target === delivery.target && old.contentId === offer.contentId && JSON.stringify(old.binding) === JSON.stringify(offer.binding) &&
        JSON.stringify(old.recipients) === JSON.stringify(delivery.recipients);
      commands.set(offer, unchanged ? old : Object.freeze({ provider, group, action, ...delivery,
        ...(offer.binding === undefined ? {} : { binding: immutableData(offer.binding) }),
        ...(offer.contentId === undefined ? {} : { contentId: identifier(offer.contentId) }),
      }));
    }
    return commands;
  }

  #move(path, modal, rootSwitchChild=this.#rootSwitchChild) {
    if(path.length===1)rootSwitchChild=null;
    const previousNavigation=this.navigationSnapshot();
    const context = modal ?? path.at(-1);
    const next = new Map(this.#providers);
    for (const [provider, { source, commands }] of this.#providers) {
      if (typeof source === 'function') {
        next.set(provider, { source, commands: this.#read(provider, source, context, commands, modal === null && path.length === 1,this.#canSelectRoot(path,modal,rootSwitchChild)) });
      }
    }
    this.#path = path;
    this.#modal = modal;
    this.#rootSwitchChild=rootSwitchChild;
    this.#providers = next;
    return this.batch(()=>this.#navigationChanged(previousNavigation));
  }

  #notify() {
    if(this.#batchDepth){this.#dirty=true;return;}
    for (const [listener, owner] of this.#listeners) {
      try { Promise.resolve(listener()).catch(error => this.report(owner, error)); }
      catch (error) { this.report(owner, error); }
    }
  }
}
