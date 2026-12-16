type Application = { language: 'kt'; contents: string };
type Apply = (request: { modResults: Application; modRequest: object }) => Promise<{ modResults: Application }>;
type Plugin = (config: object) => { mods: { android: { mainApplication: Apply } } };

const withHandoff = jest.requireActual<Plugin>('../plugins/withNetworkHandoff');
const apply = withHandoff({}).mods.android.mainApplication;
const template = '  override fun onCreate() {\n    super.onCreate()\n    loadReactNative(this)\n  }';

async function prebuild(contents: string) {
  const result = await apply({ modResults: { language: 'kt', contents }, modRequest: {} });
  return result.modResults.contents;
}

it('keeps a single network factory when prebuilding the same Android project twice', async () => {
  const first = await prebuild(template);
  expect(first).not.toBe(template);
  expect(await prebuild(first)).toBe(first);
});

it.each(['(otherClient)', ' { otherClient() }'])('refuses to override an existing Android factory written as %s', async call => {
  const another = '\n    provider.setOkHttpClientFactory' + call;
  await expect(prebuild(template.replace('    loadReactNative', another + '\n    loadReactNative')))
    .rejects.toThrow(/network handoff/);
  await expect(prebuild(await prebuild(template) + another)).rejects.toThrow(/network handoff/);
});
