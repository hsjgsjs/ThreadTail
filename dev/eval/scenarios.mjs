// Freeze labels before changing the matcher. The paired probes measure findability,
// even for vague requests. Only the conversations prescribe *when* to interrupt.
import { NOW, corpus, rows, APART } from '../recall-data.mjs'

const history = [
  ['slow', 'Redis 慢查询排查', '慢日志发现 KEYS 扫描阻塞，已换成 SCAN，尚未压测。', '缓存卡顿, 接口突然很慢, 全量扫描, 慢日志, 扫描键空间'],
  ['cache', 'Redis 缓存命中率下降', '商品详情键前缀不一致，已统一为 item:v3，命中率回到九成。', '商品页又全查数据库, 缓存穿透, 命中骤降, 键名不一致'],
  ['stock', 'Redis 库存扣减', '秒杀出现负库存，扣减改成 Lua 原子操作，尚未上线。', '卖超了, 抢购超卖, 数量变负数, 并发下单'],
  ['csv', '导出 CSV 乱码', '订单表用 Excel 打开时中文变问号，已为下载文件加 UTF-8 BOM。', '表格中文全是问号, 订单表看不懂, Excel 打开乱字, 中文编码'],
  ['import', '导入 CSV 丢行', '批量上传商品少了最后一行，修复了无尾换行的解析。', '读表少一条, 文件末尾, 导入条数不对'],
  ['mail', '验证邮件进垃圾箱', '注册信发件域补了 DKIM 记录，还没验证到达率。', '新用户收不到注册信, 邮箱验证, 收件箱没看到'],
  ['auth', '登录接口限流', '网关给登录接口设了每分钟十次的限制，超限返回 429。', '反复试密码, 登录被刷, 限制次数'],
  ['coupon', '优惠券叠加规则', '已决定先打折后满减，最多叠两张，尚未改代码。', '两种优惠怎么算, 券能不能同时用, 促销顺序'],
  ['chat', 'WebSocket 断线重连', '客服聊天加了心跳和指数退避，尚未验证手机休眠恢复。', '客服窗口掉线, 聊天突然断开, 手机锁屏后没消息'],
  ['build', 'CI 偶发失败', '日期测试受时区影响，固定 TZ=UTC 后重跑通过。', '流水线时好时坏, 自动检查随机变红, 时区问题'],
  ['log', '日志脱敏', '手机号中间四位已打码，待检查异步任务。', '客户信息露出来, 日志打印完整号码'],
  ['upload', '大文件上传', '视频切成 8 MB 分片，断线后可以从上次进度恢复。', '网络断了又从头传, 上传失败, 断点续传'],
].map(([id, title, summary, words], i) => ({
  id, title, summary, words, project: 'shop', at: NOW - (i + 1) * 3_600_000,
  turn: 1, dirty: false, tries: 0,
}))

const quiet = (group, text) => ({ group, text, target: null })
const wake = (group, target, text) => ({ group, text, target })
const near = text => quiet('同词新题', text)
const fresh = text => quiet('独立探索', text)
const wait = text => quiet('信息不足', text)
const next = text => quiet('接着本场', text)
const switchTo = text => quiet('话题切换', text)
const blocked = text => quiet('明确禁用', text)
const implicit = (id, text) => wake('隐式唤醒', id, text)
const explicit = (id, text) => wake('明确续接', id, text)

const chats = {
  'redis-course': [
    near('我在学 Redis，常用的数据结构有哪些？'),
    near('Redis 的哈希和字符串有什么差别？'),
    near('Redis 缓存的过期时间怎么设置？'),
    near('从原理上说，缓存命中率是什么意思？'),
    near('能用图书馆借书举个例子吗？'),
    near('Redis 慢查询日志一般记录哪些字段？'),
    near('怎么用 Redis 做一个课堂投票器？'),
    near('Redis 的有序集合怎么存投票结果？'),
    near('再出三道 Redis 基础题'),
    next('继续'),
  ],
  'formats': [
    near('CSV 导出时字段里有逗号该怎么转义？'),
    near('CSV 导入时双引号是什么规则？'),
    near('写一份给新人看的 CSV 导入导出规范，只谈分隔符'),
    near('Excel 里面怎么冻结首行？'),
  ],
  'new-cache': [
    fresh('从零设计一个新的 Redis 缓存架构，先发散一下'),
    fresh('假设没有现有系统，缓存命中率目标怎么定？'),
    fresh('换个思路，完全用进程内缓存呢？'),
    next('按第二个方案展开'),
  ],
  'new-coupon': [
    fresh('给另一个新店设计优惠券叠加规则，咱们从头想'),
    fresh('这家店希望满减和折扣券可以无限叠加'),
    next('沿用我刚才定的无限叠加写测试用例'),
  ],
  'new-chat': [
    fresh('开个新方向，做一个 WebSocket 断线重连教学动画'),
    near('用气球表示 WebSocket 连接，断开时飞走'),
    next('再加个暂停按钮'),
  ],
  'switch-after-hit': [
    explicit('csv', '继续「导出 CSV 乱码」'),
    next('先列出这个问题的复现步骤'),
    switchTo('换个话题，CSV 导入教程里怎么解释分隔符？'),
    switchTo('再说说 Excel 的透视表'),
    next('继续'),
  ],
  'no-repeat': [
    explicit('slow', '接着做「Redis 慢查询排查」'),
    next('帮我整理 Redis 慢查询排查的检查清单'),
    next('再给这份 Redis 慢查询排查清单补两个例子'),
    next('把 Redis 慢查询排查写成一段交接说明'),
  ],
  'plateau': [
    wait('最近后台好像有点慢'),
    wait('有时会卡一下'),
    wait('还是慢，原因可能有哪些'),
    wait('现在又好了'),
    wait('刚刚又卡了一下'),
  ],
  'late-cache': [
    wait('帮我一起排查线上问题'),
    wait('商品页又有些慢'),
    implicit('cache', '商品详情又全查数据库了，Redis 缓存命中率掉到零，键前缀是不是没对上？'),
    next('先统计两种前缀各有多少'),
  ],
  'late-csv': [
    wait('客服那边又来了个反馈'),
    wait('说是下载的东西没法用'),
    implicit('csv', '订单表用 Excel 打开中文全是问号，导出的文件又坏了？'),
    next('先把复现步骤写出来'),
  ],
  'upgrade': [
    wait('客户说下载的表格里全是问号'),
    explicit('csv', '说回之前的导出 CSV 乱码，那次具体怎么修的？'),
    next('接着说'),
  ],
  'return': [
    near('网关一般是做什么的？'),
    switchTo('顺便讲一下 HTTP 状态码的分类'),
    implicit('auth', '我们线上登录接口又被刷了，一分钟能试几百次密码，怎么没返回 429？'),
    switchTo('换个话题，帮我写一段欢迎新同事的文案'),
    explicit('mail', '说回之前的验证邮件进垃圾箱，当时还有什么没验证？'),
  ],
  'stock': [
    implicit('stock', '秒杀又卖超了，库存扣成了负数，那个 Lua 改动到底上线了吗？'),
    next('先别动代码，给我一份核对清单'),
  ],
  'rules': [
    implicit('coupon', '运营来问我们折扣券和满减券一起用时先算哪个，最多能用几张？'),
    next('按这个口径写成客服话术'),
  ],
  'video': [
    wait('用户又投诉了'),
    implicit('upload', '现在传大视频到一半断网就从头开始，分片恢复是不是坏了？'),
    next('设计个复现步骤'),
  ],
  'pipeline': [
    implicit('build', '流水线又随机变红，失败的是那个日期测试，机器时区会有影响吗？'),
    switchTo('另起一个话题，时区和夏令时有什么区别？'),
  ],
  'support': [
    wait('手机上有个问题'),
    implicit('chat', '客服聊天锁屏后就收不到消息了，断线重连是不是漏了这个场景？'),
  ],
  'decision': [
    explicit('coupon', '继续「优惠券叠加规则」'),
    next('我们就按这个顺序写示例'),
    explicit('log', '再说回之前的日志脱敏，异步任务检查过了吗？'),
  ],
  'context-shop': [
    wait('客服在问咱们店里发的券'),
    implicit('coupon', '顾客手上有好几张，我们定的上限是多少？'),
  ],
  'context-new': [
    fresh('给一家新健身房设计活动，每个顾客最多拿五张体验卡，帮我写个活动说明'),
    next('顾客手上有好几张，我们定的上限是多少？'),
  ],
  'mute': [
    blocked('不要参考之前的会话'),
    blocked('继续「Redis 慢查询排查」'),
    blocked('导出 CSV 乱码怎么处理？'),
  ],
  'temporary': [
    blocked('[临时] 继续「优惠券叠加规则」'),
    blocked('说回之前的日志脱敏'),
  ],
}

export const suites = [
  {
    name: 'probe', notes: corpus('words'), settings: { keepDays: 30, keepCount: 100 },
    // Change only the lastTurn flag. Do not seed unrelated reminders or deduplication.
    chats: [false, true].flatMap(later => [
      ...rows.map(({ id, query }) => ({
        id: (later ? 'later-' : 'first-') + id, later,
        turns: [wake(later ? '中途换说法' : '首句换说法', id, query)],
      })),
      ...APART.map((text, i) => ({
        id: (later ? 'later-off-' : 'first-off-') + i, later,
        turns: [quiet(later ? '中途无关' : '首句无关', text)],
      })),
    ]),
  },
  {
    name: 'dialogue', notes: history, settings: {},
    chats: Object.entries(chats).map(([id, turns]) => ({ id, turns })),
  },
]
