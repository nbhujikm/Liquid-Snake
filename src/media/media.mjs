import { accepted, offer, rejected } from '../infrastructure/runtime.mjs';

const commands = Object.fromEntries(['PAUSE', 'RESUME', 'SEEK', 'STOP', 'RESTORE', 'NEXT', 'PREVIOUS']
  .map(action => [action, offer('PLAYER', action, 'MEDIA')]));

export class Media {
  #request;
  #session = null;
  #saved = null;
  #queue = null;
  #savedQueue = null;
  #stepping = null;
  #loading=false;
  #cache = new Map();
  #visible = true;

  constructor(net, storage, publish, onReset = () => {}, continueQueue = async () => null, onQueueItem = () => {}) {
    this.net = net;
    this.storage = storage;
    this.publish = publish;
    this.onReset = onReset;
    this.continueQueue=continueQueue;
    this.onQueueItem=onQueueItem;
  }

  init() {
    this.#saved = null;
    this.#savedQueue=null;
    const config = this.storage.load('MEDIA') ?? { background: true };
    this.applyConfig(config);
    this.#update();
  }

  validateConfig(config) { return typeof config?.background === 'boolean'; }
  applyConfig(config) {
    if (!this.validateConfig(config)) throw new Error('Некорректная настройка MEDIA');
    this.config = Object.freeze({ background: config.background });
  }

  get session() { return this.#session && { ...this.#session }; }

  get queue() {
    return this.#queue && {...this.#queue,items:this.#queue.items.map(item=>({...item}))};
  }

  async play(id, kind = 'video', restore = null, playbackContext = null, queue = null, step = null) {
    if(step===null)this.#stepping=null;
    this.#request?.abort();
    const request = new AbortController();
    this.#request = request;
    this.#loading=true;this.#update();
    try {
      const stream = this.#cache.get(id) ?? await this.net.request('MEDIA', 'stream', playbackContext ? { id, context: playbackContext } : id, request.signal);
      if (request !== this.#request) return rejected('Запуск заменён');
      if (kind === 'short' && this.#session?.kind === 'video') {
        this.#saved = this.session;this.#savedQueue=this.#queue;
      }
      if (restore || kind === 'video') {this.#saved = null;this.#savedQueue=null;}
      this.#queue=queue;
      this.#cache.clear();
      this.#cache.set(id, stream);
      this.#session = restore ?? { id, kind, duration: stream.duration, position: 0,
        state: 'PLAYING' };
      if (!this.#visible && !this.config.background) this.#session.state = 'PAUSED';
      this.#update();
      return accepted;
    } catch (error) {
      if (request.signal.aborted) return rejected('Запуск заменён');
      throw error;
    } finally {
      if(this.#request===request){this.#loading=false;this.#update();}
    }
  }

  #update() {
    const session = this.#session;
    const actions = [];
    if (session) {
      actions.push(session.state === 'PLAYING' ? 'PAUSE' : 'RESUME', 'SEEK', 'STOP');
    }
    if (this.#saved) actions.push('RESTORE');
    if(session&&this.#queue&&!this.#stepping&&!this.#loading){
      const index=this.#queue.items.findIndex(item=>item.contentId===session.id);
      if(index>0)actions.push('PREVIOUS');
      if(index>=0&&(index+1<this.#queue.items.length||this.#queue.hasContinuation))actions.push('NEXT');
    }
    this.publish('MEDIA', actions.map(action => commands[action]));
  }

  async #step(direction) {
    if(!this.#session||!this.#queue||this.#stepping||this.#loading)return rejected('Очередь недоступна');
    const original=this.#queue,token={};
    const index=original.items.findIndex(item=>item.contentId===this.#session.id);
    const target=index+direction;
    if(index<0||target<0)return rejected('Начало очереди');
    this.#stepping=token;this.#update();
    try {
      let queue=original;
      // Each continuation is bounded and must make progress.
      if(target>=queue.items.length&&direction===1&&queue.hasContinuation){
        const extended=await this.continueQueue(queue.id);
        if(this.#stepping!==token||this.#queue!==original)return rejected('Очередь заменена');
        if(!extended)return rejected('Не удалось продолжить очередь');
        queue=extended;this.#queue=queue;
      }
      const item=queue.items[target];
      if(!item)return rejected('Конец очереди');
      const result=await this.play(item.contentId,item.kind,null,item.playbackContext,queue,token);
      if(!result.accepted||this.#stepping!==token)return result;
      await this.onQueueItem(queue,item);
      return result;
    } finally {
      if(this.#stepping===token){this.#stepping=null;this.#update();}
    }
  }

  execute(action, value) {
    const session = this.#session;
    if (action === 'RESTORE' && this.#saved) return this.play(this.#saved.id,'video',this.#saved,null,this.#savedQueue);
    if(action==='NEXT'||action==='PREVIOUS')return this.#step(action==='NEXT'?1:-1);
    if (!session) return rejected('Нет активной сессии');
    switch (action) {
      case 'PAUSE':
        if (session.state !== 'PLAYING') return rejected('Уже на паузе');
        session.state = 'PAUSED';
        break;
      case 'RESUME':
        if (session.state !== 'PAUSED') return rejected('Уже воспроизводится');
        session.state = 'PLAYING';
        break;
      case 'SEEK':
        if (!Number.isFinite(value) || value < 0 || value > session.duration) return rejected('Некорректная позиция');
        session.position = value;
        break;
      case 'STOP':
        this.dispose();
        break;
      default: return rejected('Неизвестная команда');
    }
    this.#update();
    return accepted;
  }

  lifecycle(visible) {
    this.#visible = visible;
    if (!visible && !this.config.background && this.#session?.state === 'PLAYING') this.execute('PAUSE');
  }

  dispose() {
    this.#request?.abort();
    this.#request = undefined;
    this.#session = null;
    this.#saved = null;
    this.#queue=this.#savedQueue=this.#stepping=null;this.#loading=false;
    this.#cache.clear();
    this.#update();
    this.onReset();
  }
}
