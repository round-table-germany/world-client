import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorldClient } from '../src/client.js';
import { createMockData } from '../src/mock/data.js';
import { createWorldMock, type WorldMock } from '../src/mock/index.js';
import { extractProfileFunctionMatches, mergeFunctions, myFunctions } from '../src/profile.js';
import type { WorldMemberProfile } from '../src/types.js';

const TODAY = '2026-12-13';
const profile = (categories: { code: string; values: unknown }[]) =>
  ({ profile_categories: categories }) as unknown as WorldMemberProfile;

describe('Ämter: tolerante Auswertung', () => {
  it('liest combination als Objekt, Zahl, Ziffernfolge oder combination_id', () => {
    const p = profile([
      {
        code: 'groups',
        values: {
          groups: [
            { combination: { id: 12389, function: { name: 'Vizepräsident' }, level: { name: 'RTD' } } },
            { combination: 4711, name: 'Schatzmeister' },
            { combination: '815', title: 'Sekretär' },
            { combination_id: 99 },
            { name: 'Golf' },
          ],
        },
      },
    ]);
    expect(myFunctions(p, TODAY).map((f) => f.combinationId)).toEqual([12389, 4711, 815, 99]);
    expect(myFunctions(p, TODAY)[0]!.label).toBe('Vizepräsident · RTD');
  });

  it('sucht im ganzen Profil, wenn „groups“ keine Ämter enthält', () => {
    const p = profile([
      { code: 'groups', values: { groups: [{ name: 'Golf' }] } },
      { code: 'functions', values: [{ combination: { id: 7 } }] },
    ]);
    const r = extractProfileFunctionMatches(p, TODAY);
    expect(r.searched).toBe('whole_profile');
    expect(r.matches.map((m) => m.function.combinationId)).toEqual([7]);
  });

  it('beachtet den Zeitraum und vereinigt Listen je combination.id', () => {
    const p = profile([
      {
        code: 'groups',
        values: [
          { combination: 1, start_date: '2025-07-01', end_date: '2026-06-30' },
          { combination: 2, start_date: '2027-07-01', end_date: null },
          { combination: 3, start_date: '2026-07-01', end_date: '2027-06-30' },
        ],
      },
    ]);
    expect(myFunctions(p, TODAY).map((f) => f.combinationId)).toEqual([3]);
    const f = (id: number) => ({ combinationId: id, label: '', startDate: null, endDate: null });
    expect(mergeFunctions([f(1), f(2)], [f(2), f(3)]).map((x) => x.combinationId)).toEqual([1, 2, 3]);
  });
});

describe('WorldClient.myOffices', () => {
  let mock: WorldMock;
  let client: WorldClient;
  beforeEach(async () => {
    const data = createMockData();
    // Max Mitglied: eigenes Profil ohne combination (wie im Betrieb beobachtet).
    data.members.find((m) => m.id === 1002)!.ownProfileWithoutCombinations = true;
    mock = createWorldMock(data);
    await mock.listen();
    client = new WorldClient({ baseUrl: mock.baseUrl, sleep: async () => undefined, maxRetries: 1 });
  });
  afterEach(() => mock.close());

  const tokens = async () => {
    const r = await client.login('mitglied', 'mitglied');
    if (r.kind !== 'ok') throw new Error('Login fehlgeschlagen');
    return { globalToken: r.data.global_auth_token, localToken: r.data.local_auth_token, id: r.data.me.id };
  };

  it('findet das Amt über members/<eigene ID>/, wenn my-profile/ keine combination liefert', async () => {
    const t = await tokens();
    // myFunctions auf dem eigenen Profil allein findet nichts …
    expect(myFunctions(await client.myProfile(t.localToken))).toEqual([]);
    // … myOffices liest zusätzlich members/<eigene ID>/.
    const offices = await client.myOffices(t, t.id);
    expect(offices.functions.map((f) => f.combinationId)).toEqual([1020]);
    expect('error' in offices.sources.myProfile).toBe(false);
    if (!('error' in offices.sources.myProfile)) {
      expect(offices.sources.myProfile.matches).toEqual([]);
      expect(offices.sources.myProfile.searched).toBe('whole_profile');
    }
    if (!('error' in offices.sources.memberProfile)) {
      expect(offices.sources.memberProfile.matches.map((m) => m.function.combinationId)).toEqual([1020]);
    }
  });

  it('nutzt die verbleibende Quelle, wenn eine ausfällt', async () => {
    const t = await tokens();
    const offices = await client.myOffices(t, 999_999); // members/999999/ → 403
    expect('error' in offices.sources.memberProfile).toBe(true);
    expect(offices.functions).toEqual([]);
    await expect(client.myOffices({ globalToken: 'x', localToken: 'y' }, t.id)).rejects.toThrow();
  });
});
