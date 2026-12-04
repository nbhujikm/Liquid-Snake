import { UI } from './ui.mjs';

export function mountUI(control, elements, describe, sessionView = () => '') {
  const { context, commands, result, player } = elements;
  let latestClick = 0;
  let activeContext;
  const ui = new UI(control, view => {
    if (view.context !== activeContext) result.textContent = '';
    activeContext = view.context;
    context.textContent = view.context;
    if (player) player.textContent = sessionView();
    const items = view.commands.map(command => {
      const { label, parameters, field, href } = describe(command);
      const item = document.createElement('li');
      const trigger = document.createElement(href ? 'a' : 'button');
      if (href) trigger.href = href;
      else trigger.type = 'button';
      trigger.textContent = label;
      let input;
      if (field) {
        const caption = document.createElement('label');
        caption.textContent = field.label + ' ';
        input = document.createElement('input');
        input.type = field.type;
        input.value = field.value;
        caption.append(input);
        item.append(caption, ' ');
      }
      trigger.onclick = async event => {
        event.preventDefault();
        const click = ++latestClick;
        const value = input?.type === 'number' ? input.valueAsNumber : input?.value ?? parameters;
        const response = await ui.activate(command, value);
        if (click === latestClick) result.textContent = response.message ?? (response.accepted ? '' : response.reason);
      };
      item.append(trigger);
      return item;
    });
    commands.replaceChildren(...items);
  });
  return ui;
}
