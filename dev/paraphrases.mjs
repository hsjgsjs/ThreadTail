// Fixed v1.7 evaluation set. No generated keywords, live data, model or network.
// node dev/paraphrases.mjs [plugin folder] [--verbose] [--titles] [--one]
// Each row has one target, one query about the same thing and a related but different question.
import assert from 'node:assert/strict'
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const cases = `笔记本合盖休眠耗电|电脑放进背包后机身发热，准备排查待机唤醒源。|本子扣上盖子一宿就掉了一半的电|电脑风扇怎么清灰
浏览器标签页占用内存|开启节省模式，闲置的网页会被冻结。|开了好多网站之后机器卡得动不了|站点的证书过期怎么办
机械键盘连击|排查轴体接点故障和消抖时间，未确认是否更换。|敲一下字母出来两三个|学打字有什么好的指法练习
视频会议麦克风回声|通话时扬声器漏音，尝试改用耳麦。|开会时对方总听到他自己说的话|电脑录的音怎么剪辑
旧手机数据迁移|两台设备靠近后可拷贝通讯录和聊天记录。|换新机了怎么把联系人都搬过去|手机上能开几个账号
显示器刷新率设置|外接屏只能选六十赫兹，需检查线材和接口带宽。|高刷屏连到电脑怎么还是只有六十帧|画面变成暖色的原因
磁盘剩余空间异常|定位大目录，清理系统升级留下的临时缓存。|硬盘突然满了怎么找谁占的|固态能用多少年
家用网络上行带宽|宽带测速正常，往网盘传视频很慢，待确认套餐限速。|下载挺快为啥发大文件给朋友特别久|家里怎么拉第二根网线
无线耳塞左右音量差|检查出声孔的滤网，更换耳帽并关闭听力补偿。|蓝牙听歌一边响一边轻|路上戴耳机跑步容易掉
触控板手势失效|多指滚动无响应，恢复驱动后重新测试。|两个手指往下滑翻不了页|屏幕怎么用手写笔
编译依赖下载超时|构建工具访问软件源很慢，已配置本地镜像。|打包工程老卡在拉第三方库那一步|程序退出时要怎么释放内存
表格导入丢失前导零|工号列要先按文本格式读取，避免识别为数值。|打开电子表以后编号开头的0不见了|怎么给表格画斜线表头
容器时区偏移|服务日志比北京时间早八小时，检查运行环境变量。|线上打印的日期比本地慢了八个钟头|容器怎么限制 CPU 核数
移动网页软键盘遮挡|聊天输入框被底部盖住，打算监听可视窗口变化。|在手机浏览器打字看不见正在输的内容|怎么给手机页面加个进度条
邮件附件大小限制|公司邮箱的大文档被退回，准备改用共享链接。|给同事发压缩包太大寄不过去|怎么给同事写一封请假信
冰箱冷藏室积水|后壁排水孔堵塞，清理后观察是否继续结冰。|放菜的那一格底下一滩水|熟饭放冰箱能存几天
电饭锅煮饭夹生|米粒中间发硬，准备调整浸泡时间和用水量。|焖出来的米饭里面还是硬芯|米袋子里长虫了怎么办
咖啡萃取酸涩|调整手冲的研磨粗细、水温和粉水比例。|自己冲的豆子喝起来特别酸|下午喝咖啡会睡不着吗
羊毛衫缩水|讨论了温和浸洗和恢复原来尺寸的方法。|毛衣洗完小了一圈怎么救|怎么把衣服上的油渍洗掉
租住公寓押金纠纷|房东以家具损坏为由扣款，保存交房时的照片。|退租了钱一直没还给我|租房合同能不能一年一签
电动车续航衰减|冬季电池容量下降，核实胎压和低温影响。|天一冷充满电骑不了几公里就没电了|电动自行车需要上什么牌照
自来水龙头滴漏|关闭阀门后仍渗水，准备替换密封垫。|厨房那个开关拧紧了还滴答滴答|水槽下面有味道怎么清洗
书桌椅高度调节|久坐后肩颈僵硬，校对坐姿与扶手角度。|办公坐久了脖子酸桌子要多高|实木家具怎么打蜡
快递包裹冒签|物流显示本人收货，核实驿站和派件照片。|网上买的东西说我签收了可我没拿到|寄大件哪家便宜
健身房会员暂停|出差期间可申请冻结月卡，确认恢复使用日期。|外地待一阵进不了场能给我停卡吗|第一次练深蹲用多重
燃气灶点火困难|更换电池并清洁火盖，等待维修反馈。|做饭的炉子打不着只有哒哒声|不粘锅能放洗碗机吗
室内空气湿度控制|梅雨季墙面潮湿，比较除湿机与空调效果。|家里到处湿漉漉开什么模式好|卧室换气扇噪音太大
公交卡余额退还|异地离开前可以在指定服务网点办理销卡。|不在这城市了坐车的卡里剩的钱能拿回来吗|公交站要走多远
行车记录仪循环录像|存储卡写满后未自动覆盖，检查锁定片段。|车上拍路况的机器满了就不录了|停车一定要拉手刹吗
纸质图书霉斑|旧书页发黄有异味，讨论通风与干燥保存。|书架上的老书长了黑点还有股霉味|想找适合小学生的书`.split('\n').map(s => s.split('|'))
const fresh = `古代的科举是怎么考的
给我取几个英文名字
如何制作草莓果酱
今天能看到月食吗
中世纪建筑有哪些特征
帮我优化一下自我介绍
为什么鲸鱼不是鱼
前端如何实现虚拟列表
游戏掉帧的原因有哪些
全景照片怎么拼接
淘宝店铺如何申请营业执照
明年什么时候放假
键值数据库如何扩容
写一段函数判断闰年
雪山上的气压低吗
沙漠里什么植物能活
纸飞机要怎么折
计算圆柱的体积
纪录片推荐几部
石油价格的影响因素
骑马要准备哪些装备
介绍一下围棋规则
异地办理身份证需要什么
炒菜买哪种食用油
为什么早上看到的太阳是红色
打印机无法连接到路由器
怎么用定时器提醒喝水
周末去海边要带些啥
英语动词的过去式有哪些
这张地图上哪里是火车站`.split('\n')
assert.equal(cases.length, 30)
assert.equal(fresh.length, 30)
assert.ok(cases.every(row => row.length === 4))
const folder = path.resolve(process.argv.slice(2).find(s => !s.startsWith('--')) ?? path.join(import.meta.dirname, '../plugin'))
const now = Date.UTC(2026, 11, 26)
const base = { projectKey: 'bench', origin: 'user', state: 'ready', lastTurn: null }
const flags = process.argv
const notes = cases.map(([title, summary], i) => ({
  id: 's' + i, title, summary: flags.includes('--titles') ? '' : summary,
  project: 'bench', at: now - (i + 1) * 3600000, turn: 1, dirty: false, tries: 0,
}))
const plugin = loadPlugin(folder, {
  now, sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
  settings: { onlyRelated: flags.includes('--strict'), maxAttach: flags.includes('--one') ? 1 : 2 },
  storage: { state: { projects: { bench: 'bench' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
  sessionsRead: () => { throw Error('unexpected raw session read') },
})
const stats = { targets: cases.length, top1: 0, found: 0, wrongOnly: 0, otherIds: 0, near: 0, fresh: 0, wrongDetails: 0 }
const queries = []
let serial = 0
async function run(text, kind, target) {
  const id = 'q' + serial++
  const r = await plugin.hook('session.beforeSend', { sessionId: id, session: { ...base, id }, text })
  const hint = r?.attach[0]?.text ?? ''
  const ids = [...hint.matchAll(/id: (s\d+)/g)].map(m => m[1])
  queries.push({ text, kind, target, ids })
  if (kind === 'target') {
    if (target === ids[0]) stats.top1++
    if (ids.includes(target)) stats.found++
    else if (ids.length) stats.wrongOnly++
  } else if (hint) stats[kind]++
  stats.otherIds += ids.filter(x => x !== target).length
  if (notes.some(n => n.summary && target !== n.id && hint.includes(n.summary))) stats.wrongDetails++
  if (!flags.includes('--cases') && flags.includes('--verbose') && (target !== ids[0] || ids.length > 1)) console.log(kind, text, '=>', ids.join(','))
}
for (const [i, [, , query, near]] of cases.entries()) {
  await run(query, 'target', notes[i].id)
  await run(near, 'near')
  await run(fresh[i], 'fresh')
}
assert.equal(plugin.questions.length, 0)
console.log(JSON.stringify(flags.includes('--cases') ? { notes, queries } : stats))
