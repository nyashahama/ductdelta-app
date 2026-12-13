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
} as const;
