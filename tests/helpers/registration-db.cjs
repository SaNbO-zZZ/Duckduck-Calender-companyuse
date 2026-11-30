// In-memory PostgREST transport. SQL constraints, trigger and lease are also exercised in registration-bot.sql.
const { randomUUID } = require('node:crypto');
module.exports = function setup(t) {
  const users = ['ou_Applicant', 'ou_Mentor', 'ou_Hr'].map((open_id, i) => ({
    open_id,
    name: ['甲', '乙', '丙'][i],
    is_active: true,
    default_mentor_open_id: null,
  }));
  const tables = {
    feishu_users: users,
    calendar_submission: [],
    registration_notice: [],
    feishu_bot_event: [],
    calendar_runtime_cache: [],
  };
  const notices = (row) => {
    if (row.status === 'active')
      users.find((u) => u.open_id === row.applicant).default_mentor_open_id = row.mentor;
    for (const recipient of new Set([row.mentor, row.hr]))
      tables.registration_notice.push({
        submission_id: row.id,
        revision: row.revision,
        recipient,
        snapshot: structuredClone(row),
        sent_at: null,
        available_at: '2000-01-01',
      });
  };
  const network = t.mock.method(global, 'fetch', async (u, init = {}) => {
    const url = new URL(u),
      p = url.searchParams,
      table = url.pathname.split('/').pop();
    const value = init.body ? JSON.parse(init.body) : null;
    if (table === 'claim_registration_sync') {
      const row = tables.calendar_submission.find(
        (r) =>
          r.id === value.p_id &&
          r.base_sync_state === 'pending' &&
          (r.base_lease_until === '-infinity' || Date.parse(r.base_lease_until) <= Date.now()),
      );
      if (!row) return Response.json([]);
      row.base_sync_attempts++;
      row.base_lease_until = new Date(Date.now() + 120000).toISOString();
      return Response.json([row]);
    }
    const rows = tables[table];
    if (!rows) throw Error('Unexpected path ' + url.pathname);
    const hits = rows.filter((row) =>
      [...p].every(([k, v]) => {
        const x = row[k];
        if (v.startsWith('eq.')) return String(x) === v.slice(3);
        if (v.startsWith('in.(')) return v.slice(4, -1).split(',').includes(x);
        if (v === 'is.null') return x == null;
        if (v.startsWith('lte.')) return x === '-infinity' || Date.parse(x) <= Date.parse(v.slice(4));
        if (v.startsWith('gt.'))
          return /^[0-9]+$/.test(v.slice(3))
            ? x > Number(v.slice(3))
            : Date.parse(x) > Date.parse(v.slice(3));
        if (v.startsWith('lt.')) return x < Number(v.slice(3));
        return true;
      }),
    );
    if (!init.method || init.method === 'GET') return Response.json(hits);
    if (init.method === 'POST') {
      const conflict = p.get('on_conflict'),
        prior = rows.find((r) => conflict && r[conflict] === value[conflict]);
      if (prior) {
        if (init.headers.Prefer?.includes('merge-duplicates')) Object.assign(prior, value);
        return Response.json([]);
      }
      const row = {
        id: randomUUID(),
        status: 'active',
        revision: 1,
        record_id: null,
        mentor_state: 'pending',
        hr_state: 'pending',
        base_lease_until: '-infinity',
        base_sync_attempts: 0,
        base_sync_state: 'pending',
        ...value,
      };
      rows.push(row);
      if (table === 'calendar_submission') notices(row);
      return Response.json([row]);
    }
    if (init.method === 'PATCH') {
      for (const row of hits) {
        Object.assign(row, value);
        if (table === 'calendar_submission' && value.revision) notices(row);
      }
      return Response.json(hits);
    }
    throw Error('Unexpected method');
  });
  return { tables, users, network };
};
