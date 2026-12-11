import { CommandOffers, navigationOffer, rejected, immutableData } from '../infrastructure/runtime.mjs';

export class Settings {
  commandOffers = new CommandOffers();
  #owners=new Map();

  connect(registry) {
    for(const [address,block] of registry.entries()){
      if(typeof block.updateSetting==='function')this.#owners.set(address,block);
    }
  }

  init() {
    const edits=[];
    for(const [owner,block] of this.#owners){
      for(const action of block.settingActions??[]){
        edits.push(immutableData({group:'SETTINGS',action,target:'SETTINGS',binding:{owner}}));
      }
    }
    const open=navigationOffer('SETTINGS');
    this.commandOffers.publish(context=>context==='SETTINGS'?[open,...edits]:[open]);
  }

  async execute(action,value,command) {
    const owner=this.#owners.get(command?.binding?.owner);
    if(!owner||!owner.settingActions.includes(action))return rejected('Настройка недоступна');
    const result=await owner.updateSetting(action,value);
    if(result.accepted)this.init();
    return result;
  }

  recover(){this.init();}
}
