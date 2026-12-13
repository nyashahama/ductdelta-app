import { ApiError, describeError, NetworkError, retryableRead } from './errors';

it('does not promise that an interrupted upload, login or read has been saved', () => {
  for (const error of [new NetworkError('offline'), new NetworkError('slow', true), new ApiError(503, { code: 'storage_pressure' })]) {
    expect(describeError(error)).not.toMatch(/saved|send later/);
    expect(retryableRead(error)).toBe(true);
  }
});

it('offers typing only for a speech outage', () => {
  expect(describeError(new ApiError(503, { code: 'degraded', degraded_features: ['typed_input'] })))
    .toBe('Voice transcription is unavailable. You can type instead.');
  expect(describeError(new ApiError(503, { code: 'degraded', degraded_features: ['brain'] })))
    .toBe('The assistant is unavailable right now.');
});

it('offers a retry for a temporary read failure but leaves missing or unauthorized records alone', () => {
  for (const status of [400, 401, 403, 404, 410, 422]) {
    expect(retryableRead(new ApiError(status, null))).toBe(false);
  }
  for (const status of [408, 429, 500, 502, 503]) {
    expect(retryableRead(new ApiError(status, null))).toBe(true);
  }
});
