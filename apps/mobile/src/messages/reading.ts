export const readingText = {
  within: 'Within range',
  difference: (value: string, unit: string, direction: 'below' | 'above') => {
    const below = direction === 'below';
    const amount = value === '0' ? 'Less than 0.001' : value;
    return {
      status: `${value === '0' ? '<0.001' : value} ${unit} ${below ? 'low' : 'high'}`,
      detail: `${amount} ${unit} ${below ? 'below' : 'above'} the expected range`,
    };
  },
  pressure: 'Pressure',
  pressureTest: 'Pressure test',
  test: 'Test',
  measurement: 'Measurement',
  finishEntering: 'Finish entering the reading',
  below: 'Below range',
  above: 'Above range',
  expected: 'Expected',
  after: 'After',
  before: 'Before',
  decreaseCorrection: 'Decrease corrected reading',
  enterValue: 'Enter value',
  increaseCorrection: 'Increase corrected reading',
  draftFailed: 'Couldn’t save the reading draft',
  draftFailedHint: 'Check your phone’s storage. Keep this visit open until the reading is saved or recorded.',
  decrease: 'Decrease reading',
  increase: 'Increase reading',
  saveCorrection: (value: string, unit: string) => `Save correction · ${value} ${unit}`,
  maxDigits: (max: number) => `Use up to ${max} digits before recording.`,
  chooseUnit: (unit: string) => `Choose ${unit} or a compatible unit before recording.`,
  record: (online: boolean, value: string, unit: string) => `${online ? 'Record' : 'Save on phone'} · ${value} ${unit}`,
  valueSaved: (answer: string) => `${answer} saved`,
} as const;
