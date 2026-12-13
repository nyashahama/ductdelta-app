export const draftText = {
  leaveQuestion: 'Leave without saving?',
  leave: 'Leave without saving',
  unsavedChanges: 'Your latest changes will be lost. Any earlier draft saved on this phone will stay as it was.',
  retryLabel: 'Draft not saved. Retry saving draft',
  checkSpace: 'Check the free space on your phone.',
  retry: 'Draft not saved. Retry',
  saving: {
    reading: { title: 'Saving reading', message: 'Waiting for this phone to save your reading.' },
    job: { title: 'Saving job draft', message: 'Waiting for this phone to save your job draft.' },
    repair: { title: 'Saving repair draft', message: 'Waiting for this phone to save your repair draft.' },
  },
  saved: 'Saved drafts',
  title: 'Drafts',
  checkSaved: 'Check saved drafts',
  unfinishedCount: (count: number) => count === 1 ? '1 unfinished draft' : `${count} unfinished drafts`,
} as const;
