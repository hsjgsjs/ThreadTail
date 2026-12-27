// How often an older session is found when it is asked about in other words.
// Uses the fixed synthetic summaries in recall-notes.json. No external model access.
//   node dev/recall.mjs A|B|C|all [plugin folder]
// A and B were used to settle the matching; C was written before and only looked at afterwards.
import fs from 'node:fs'
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const HERE = import.meta.dirname, KEPT = path.join(HERE, 'recall-notes.json')
const NOW = Date.UTC(2026, 11, 26), DAY = 86_400_000
// Title | what the user asked | what the agent answered | the question much later
const SETS = {
  A: `登录接口限流|给登录接口加上限流，每分钟最多 10 次|用 Redis 计数实现，超过就返回 429，已合并|接口老是被人刷怎么办
导出 CSV 乱码|导出的 CSV 用 Excel 打开中文是乱码|给文件加了 UTF-8 BOM，Excel 打开正常|客户说下载的表格里全是问号
Postgres 端口冲突|本地 Postgres 起不来，提示 5432 被占用|改用 5433，更新了 .env 和 docker-compose|本地数据库又连不上了
图片懒加载|商品列表图片太多，首屏要 4 秒，做懒加载|用 IntersectionObserver，首屏降到 1.6 秒|首页打开好慢
支付回调重复处理|支付宝回调偶尔来两次，订单被处理了两遍|加了幂等键和唯一索引，重复回调直接返回成功|有用户被扣了两次款
Docker 镜像瘦身|镜像有 1.8G，太大了|改成多阶段构建加 alpine，降到 210MB|部署的时候拉包特别久，能不能小一点
深色模式|加一个深色模式，默认跟随系统|用 CSS 变量和 prefers-color-scheme 实现|晚上看太刺眼了，有没有夜间主题
CI 偶发失败|GitHub Actions 里有个测试时好时坏|是时区引起的，固定 TZ=UTC 后稳定了|流水线隔三差五就红
购物车状态丢失|刷新页面后购物车就空了|把状态存进 localStorage，登录后再合并|用户反映加购的东西没了
搜索支持拼音|商品搜索要支持拼音首字母|加了拼音字段和前缀索引|输入 sj 想能找到手机
验证邮件进垃圾箱|注册的验证邮件都进了垃圾箱|配置了 SPF、DKIM 和 DMARC|新用户收不到注册信
定时任务重复执行|多实例部署后每日对账跑了两次|加了 Redis 分布式锁，只有一个实例执行|凌晨那个 job 起了好几份`,
  B: `前端升级 Vue 3|把前端从 Vue 2 升级到 Vue 3|用 @vue/compat 过渡，还剩 12 个组件没改|那次框架迁移还差多少没做完
内存泄漏排查|Node 服务跑两天就 OOM|EventEmitter 的监听没有移除，已修，在观察|服务隔几天就自己重启
后台权限模型|后台要按角色控制菜单和接口|设计了 RBAC，用户、角色、权限三张表|运营不该看到财务的页面
订单表分区|订单表有八千万行，查询很慢|按月分区，两年前的归档到冷库|历史单据查起来要十几秒
大文件上传|用户传 2G 的视频经常断|做了分片上传和断点续传|传到一半网断了又得从头来
网站国际化|网站要支持英文和日文|用 i18n 资源文件，日期和货币按地区格式化|日本客户要看他们的语言
优惠券叠加规则|满减券和折扣券能不能一起用|定为先折扣后满减，最多叠两张|两种促销同时生效时怎么算钱
WebSocket 断线重连|客服聊天窗口经常掉线|加了心跳和指数退避重连|在线客服聊着聊着就没反应
SQL 注入修复|安全扫描报搜索接口拼接 SQL|改成参数化查询，并加了测试|上次审计报的那个漏洞补了没
接口文档生成|后端接口没有文档，前端老来问|从代码自动生成 OpenAPI，放在 /docs|怎么让前端自己查到有哪些 API
日志脱敏|日志里打印了用户手机号|在 logger 里统一打码|排查问题时别把客户信息露出来
库存超卖|秒杀时库存变成了负数|用 Lua 脚本原子扣减库存|抢购时卖出的比有的还多`,
  C: `膝盖上下楼疼|上下楼膝盖疼，平地走没事|可能是髌股关节的问题，建议练股四头肌，少蹲跪，两周不好转去骨科|爬山回来腿又不舒服了
租房合同押金条款|房东说提前退租押金不退，合同没写清楚|合同没约定就按实际损失赔，建议先协商并留聊天记录|房子不想住了钱能要回来吗
路由器信号差|卧室的 Wi-Fi 信号只有一格|建议加 mesh 子节点，或把路由器移到客厅中间，信道改成 149|躺床上刷视频老是转圈
孩子不肯睡午觉|三岁孩子中午怎么哄都不睡|不用强求，安排安静时间，晚上提前半小时上床|小朋友白天精力太旺盛了
个税专项附加扣除|房贷和赡养老人能不能同时扣|可以同时享受，在个税 App 里分别填报|今年报税能少交多少
咖啡豆太酸|手冲咖啡喝起来很酸|水温提到 93 度，研磨调细一点，换中深烘的豆子|早上那杯的味道总是不对
机械键盘连击|键盘按一下 e 会出来两个|轴体触点氧化，喷触点清洁剂，不行就换轴|打字的时候字母会重复
签证材料清单|去日本自由行要准备什么材料|在职证明、近半年流水、照片和申请表，由旅行社代办|樱花季想出国玩怎么办手续
阳台番茄不结果|番茄光开花不结果|温度高时授粉不良，傍晚轻轻摇花，补磷钾肥|种的菜只长叶子
笔记本风扇噪音|笔记本一开机风扇就狂转|清灰换硅脂，并在后台关掉吃 CPU 的更新程序|开会时机器像要起飞一样吵
英语听力提升|看美剧不看字幕就听不懂|每天精听十分钟，先听写再对照，材料选慢速新闻|外国人说话太快跟不上
冰箱结霜|冷藏室后壁结了很厚的冰|排水孔堵了，断电化冰后疏通，再检查门封条|里面冻住了抽屉拉不开`,
}
const APART = ['帮我写一句生日祝福', '解释一下量子纠缠', '推荐一本讲历史的书', '把这段话翻译成法语：谢谢你的帮助', '什么是 CAP 定理', '给我的猫起个名字', '吉他入门怎么练', 'vim 怎么退出', 'Rust 和 Go 有什么区别', '写一个匹配邮箱的正则', '今天晚饭吃什么好', '周报怎么写得简洁一点']
const LATEST = ['调整页脚链接', '升级 eslint 配置', '补充 README 安装说明', '统一按钮圆角']

const rows = Object.entries(SETS).flatMap(([set, text]) =>
  text.split('\n').map((line, i) => { const [title, user, assistant, query] = line.split('|'); return { set, id: `${set}${i}`, title, user, assistant, query } }))
const base = { project: 'shop', turn: 1, dirty: false, tries: 0, summary: '', words: '' }
const start = { seen: [], forgotten: [], spent: { day: '', count: 0 }, projects: { shop: 'shop' }, filled: ['shop'], checked: NOW, trouble: '' }
const settings = { keepDays: 30, keepCount: 100, dailyLimit: 200 }
const session = (id, title) => ({ id, title, projectKey: 'shop', origin: 'user', lastTurn: null })
const old = rows.map(({ id, title }, i) => ({ ...base, id, title, at: NOW - (8 + i / 3) * DAY }))
const latest = LATEST.map((title, i) => ({ ...base, id: `n${i}`, title, at: NOW - (i + 1) * DAY }))

if (!['all', 'A', 'B', 'C'].includes(process.argv[2])) {
  throw new Error('Usage: node dev/recall.mjs A|B|C|all [plugin folder]')
}

const said = JSON.parse(fs.readFileSync(KEPT, 'utf8'))
const folder = path.resolve(process.argv.slice(3).find(s => !s.startsWith('--')) ?? path.resolve(HERE, '../plugin'))
// Complementary masks simulate projects where only half of the old notes have keywords.
const parity = process.argv.includes('--even') ? 0 : process.argv.includes('--odd') ? 1 : null
const corpus = how => [...old, ...latest].map((note, i) => ({
  ...note,
  summary: how === 'titles' ? '' : (said[note.id]?.summary ?? ''),
  words: how === 'words' && (parity === null || i % 2 === parity) ? (said[note.id]?.words ?? '') : '',
}))
const run = async (text, how) => {
  const notes = corpus(how)
  const plugin = loadPlugin(folder, { now: NOW, settings: { ...settings, onlyRelated: process.argv.includes('--strict') }, storage: { state: { ...start, notes: Object.fromEntries(notes.map((note) => [note.id, note])) } }, sessions: notes.map(({ id, title }) => session(id, title)) })
  const got = await plugin.hook('session.beforeSend', { sessionId: 'q', session: session('q', null), text })
  const hint = got?.attach[0].text ?? ''
  const ids = [...hint.matchAll(/id: (\w+)/g)].map(([, id]) => id)
  const summaries = ids.filter((id) => said[id]?.summary && hint.includes(said[id].summary))
  return { ids, summaries, chars: Array.from(hint).length }
}
const exporting = process.argv.includes('--cases')
for (const how of exporting ? ['words'] : ['titles', 'summary', 'words']) {
  const asked = rows.filter(({ set }) => process.argv[2] === 'all' || set === process.argv[2])
  const got = await Promise.all(asked.map(async (row) => ({ ...row, ...await run(row.query, how) })))
  const missed = got.filter(({ id, ids }) => !ids.includes(id))
  const apart = await Promise.all(APART.map((text) => run(text, how)))
  if (exporting) {
    const queries = [
      ...got.map(({ query: text, id: target, ids }) => ({ text, target, ids, kind: 'target' })),
      ...apart.map(({ ids }, i) => ({ text: APART[i], kind: 'fresh', ids })),
    ]
    console.log(JSON.stringify({ notes: corpus(how), queries }))
    continue
  }
  const unrelated = apart.flatMap(({ ids }) => ids).filter((id) => !id.startsWith('n'))
  const wrongDetails = apart.flatMap(({ summaries }) => summaries)
  console.log(`${how.padEnd(8)} found ${got.length - missed.length}/${got.length} | unrelated prompts: ${apart.length}, with hints: ${apart.filter(({ chars }) => chars).length}, old IDs: ${unrelated.length}, summaries: ${wrongDetails.length}, total hint chars: ${apart.reduce((n, { chars }) => n + chars, 0)}`)
  if (how === 'words') for (const { title, query, id, ids } of missed) console.log(`  missed ${title} <- ${query}\n         ${said[id].words}\n         got ${ids}`)
}
