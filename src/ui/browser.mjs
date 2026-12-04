import { UI } from './ui.mjs';

export function mountUI(control, { context, commands, result }, describe) {
  const ui = new UI(control, view => {
    context.textContent = view.context;
    const items = view.commands.map(command => {
      const { label, parameters } = describe(command);
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.onclick = () => {
        const response = ui.activate(command, parameters);
        result.textContent = response.accepted
          ? (response.message ?? 'Команда принята.')
          : 'Команда отклонена.';
      };
      item.append(button);
      return item;
    });
    commands.replaceChildren(...items);
  });
  return ui;
}
