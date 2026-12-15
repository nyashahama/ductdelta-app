export const updateText = {
  instructions: 'Update instructions',
  getUpdate: 'Get the update',
  title: 'Update DuctDelta',
  required: 'Update required',
  keepInstalled: 'Do not uninstall DuctDelta or clear its data. That would delete your unsent work.',
  checkFailed: 'Couldn’t check for unsent changes. Keep the app installed.',
  contactAdmin: 'Get the update from your app store or contact your administrator.',
  lastSaved: (when: string) => `Last saved on this phone · ${when}`,
} as const;
