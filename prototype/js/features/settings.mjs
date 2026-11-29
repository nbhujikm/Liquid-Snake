// Settings owns its placeholder content, not the root navigation.
export function createSettingsFeature({sectionTitle}){
  return Object.freeze({render(button){sectionTitle.textContent=button.getAttribute('aria-label')||button.textContent.trim();}});
}
