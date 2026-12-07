// Run against scripts/preview-phase3.cjs, which serves synthetic data on loopback.
const assert = require('node:assert/strict');
const test = require('node:test');
const { chromium } = require('playwright');

const fixtureDocs = [
  {
    slug: 'r000000000276-c1',
    title: '团队公约与 AI 账号规范宣讲',
    category: '章节',
    version: 'r000000000276',
    duck_sticker_id: '01',
    is_pinned: false,
    summary: '团队公约与 AI 账号规范宣讲',
    markdown_content:
      '团队公约与 AI 账号规范宣讲\n\n发言人：Cisco Zhang、billy、Vicky\n\n**核心要点**\n\n- 明确团队基础规范。',
  },
  {
    slug: 'r000000000276-c2',
    title: '团队基础规范与考勤制度',
    category: '章节',
    version: 'r000000000276',
    duck_sticker_id: '02',
    is_pinned: true,
    summary: '团队基础规范与考勤制度',
    markdown_content: [
      '团队基础规范与考勤制度',
      '',
      '    **01 工作时间与请假**',
      '',
      '    - 默认工作时间为 10:00 至 18:00，不强制打卡。',
      '',
      '    - 迟到、早退、请假及换班须在鸭鸭日历登记。周末加班自愿，无需登记。',
    ].join('\n'),
  },
  {
    slug: 'r000000000276-c3',
    title: 'AI 账号与额度管理规范',
    category: '章节',
    version: 'r000000000276',
    duck_sticker_id: '03',
    is_pinned: false,
    summary: 'AI 账号与额度管理规范',
    markdown_content: [
      'AI 账号与额度管理规范',
      '',
      '| **账号类型** | **额度分配规则** | **使用与报备要求** |',
      '| --- | --- | --- |',
      '| Codex 账号 | 每月分配 100 多美金的 API 额度。 | 每两人共用一个账号。<br>换号前须提前报备。 |',
      '| Devin 账号 | 每周 300 美金。 | 按 20% 比例分配，超出需申请。 |',
    ].join('\n'),
  },
  {
    slug: 'r000000000276-c4',
    title: '待办事项',
    category: '章节',
    version: 'r000000000276',
    duck_sticker_id: '05',
    is_pinned: false,
    summary: '待办事项',
    markdown_content: '待办事项\n\n- [ ] 修改值日表，修正其中的日期错误。\n\n- [ ] 检查机器人通知。',
  },
];

test('charter layout, markdown rendering and entry navigation work cleanly on desktop and mobile', async () => {
  const baseUrl = 'http://127.0.0.1:' + Number(process.env.DUCKY_LOCAL_PREVIEW_PORT || 4173);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.route('**/api/charter', (route) =>
      route.fulfill({
        json: {
          docs: fixtureDocs,
          version: 'r000000000276',
          read: 12,
          total: 19,
          acknowledged: false,
        },
      }),
    );

    // Desktop navigation from Calendar header to Charter.
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.desktop-charter').click();
    await page.locator('.book-toc').waitFor();

    const desktop = await page.evaluate(() => {
      const toc = document.querySelector('.book-toc');
      const main = document.querySelector('.book-main');
      const chapters = [...document.querySelectorAll('article.chapter')];
      const tocRect = toc.getBoundingClientRect();
      const mainRect = main.getBoundingClientRect();
      const tableWrap = document.querySelector('.chapter-table-wrap');
      const table = tableWrap.querySelector('table');
      const taskList = document.querySelector('.chapter ul.contains-task-list');
      const cta = document.querySelector('.read-card .primary');
      return {
        tocDisplay: getComputedStyle(toc).display,
        tocRight: tocRect.right,
        tocTop: tocRect.top,
        tocWidth: tocRect.width,
        mainLeft: mainRect.left,
        mainTop: mainRect.top,
        mainWidth: mainRect.width,
        opacities: chapters.map((el) => Number(getComputedStyle(el).opacity)),
        preCount: document.querySelectorAll('.chapter pre').length,
        hasLiteralBr: table.textContent.includes('<br>'),
        brElementCount: table.querySelectorAll('br').length,
        duplicateTitleParagraph: document
          .querySelector('#r000000000276-c1 .chapter-body p')
          .textContent.trim(),
        taskListStyle: getComputedStyle(taskList).listStyleType,
        ctaHeight: cta.getBoundingClientRect().height,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });

    assert.notEqual(desktop.tocDisplay, 'contents');
    assert(desktop.tocWidth >= 200, 'desktop TOC sidebar should have full column width');
    assert(desktop.mainWidth >= 600, 'desktop main column should occupy primary width');
    assert(desktop.tocRight < desktop.mainLeft, 'TOC and main column should sit side by side');
    assert(Math.abs(desktop.tocTop - desktop.mainTop) <= 4, 'TOC and main column should align at top');
    assert.deepEqual(desktop.opacities, [1, 1, 1, 1]);
    assert.equal(desktop.preCount, 0, 'legacy 4-space lines should not render as code blocks');
    assert.equal(desktop.hasLiteralBr, false, 'table cells should not show literal <br> text');
    assert.equal(desktop.brElementCount, 1, 'table cells should render <br> as a real line break');
    assert.match(desktop.duplicateTitleParagraph, /^发言人：/);
    assert.equal(desktop.taskListStyle, 'none');
    assert(desktop.ctaHeight <= 52, 'CTA button should stay compact and single-line');
    assert.equal(desktop.overflowX, 0);

    // Mobile navigation from Calendar menu to Charter across 390px and 360px viewports.
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(baseUrl, { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '日历菜单' }).click();
      await page.locator('.mobile-charter').click();
      await page.locator('.book-toc').waitFor();

      const mobile = await page.evaluate(() => {
        const toc = document.querySelector('.book-toc');
        const main = document.querySelector('.book-main');
        const tocRect = toc.getBoundingClientRect();
        const mainRect = main.getBoundingClientRect();
        const tableWrap = document.querySelector('.chapter-table-wrap');
        const table = tableWrap.querySelector('table');
        return {
          tocDisplay: getComputedStyle(toc).display,
          tocWidth: tocRect.width,
          tocBottom: tocRect.bottom,
          mainTop: mainRect.top,
          mainWidth: mainRect.width,
          preCount: document.querySelectorAll('.chapter pre').length,
          tableFits: table.scrollWidth <= tableWrap.clientWidth + 1,
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });

      assert.notEqual(mobile.tocDisplay, 'contents');
      assert(mobile.tocWidth >= width - 40, `mobile TOC card should span viewport at ${width}px`);
      assert(mobile.tocBottom <= mobile.mainTop, `mobile TOC should stack above main at ${width}px`);
      assert(mobile.mainWidth <= width, `mobile main column should stay inside viewport at ${width}px`);
      assert.equal(mobile.preCount, 0);
      assert.equal(mobile.tableFits, true, `3-column table should fit without clipping at ${width}px`);
      assert.equal(mobile.overflowX, 0, `mobile page should have zero horizontal overflow at ${width}px`);
    }
  } finally {
    await browser.close();
  }
});
