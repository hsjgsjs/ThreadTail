// Unseen-topic check for the v1.5 matcher. Freeze these before experimenting.
// No agent, paid model, real sessions or generated synonyms. Titles and summaries only.
// node dev/everyday.mjs [plugin folder]
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const topics = `洗衣机脱水震动|甩干时面板抖得厉害，准备调平机脚，检查运输螺栓。|衣服洗到最后整台都在跳，怎么办
汽车蓄电池亏电|车辆停放两周后无法启动，曾经搭电，待测静态电流。|车子放几天又打不着火了
民航托运行李限额|经济舱免费额度一件二十三公斤，需按航司核对。|坐飞机那个大箱子能带多重
降噪耳机通透模式|开启环境声后听得到地铁广播，切换方式是长按左耳。|戴着听歌怎么才能听见外面的人说话
木地板受潮鼓包|漏水后边缘翘起，先除湿，再请师傅检查伸缩缝。|家里铺的板子泡了之后拱起来了
退货运费险|网上买的衣服尺码不合适，退回时可按规则申请理赔。|寄回卖家那笔快递钱谁出
手机屏幕自动亮度|夜间环境下显示过暗，调整自适应显示设置。|一到晚上看不清字，怎么让它别自己变暗
电热水器容量选择|两人连续淋浴，比较储水式六十升和八十升。|两口子接着洗澡要买多大的
自行车刹车异响|雨后碟片有油污，制动时有尖锐摩擦声。|骑车捏闸总是吱吱叫
阳台多肉浇水频率|盆土完全干透后再浇，冬季减少次数防止烂根。|那几盆绿植隔几天给点水
宠物猫自动喂食器|出差期间每天定量投粮，并请朋友上门确认。|人不在家怎么让猫咪按时吃饭
公积金提取流程|租赁住房可在线申请，需要提交租赁材料和身份证明。|租房怎么把单位每月交的那笔住房钱取出来
无线鼠标指针漂移|更换接收器接口，清理传感器并测试桌垫。|光标没碰也会自己乱跑
投影仪梯形校正|设备侧放时画面倾斜，已启用四角矫正。|投到墙上不是长方形怎么调
高铁改签手续费|出发时间改变，核对铁路车票变更规则和补差价。|赶不上这趟火车换下一班要加钱吗
冷冻牛肉解冻|前一晚移入冷藏室，次日烹饪。|从冰柜拿出来的肉怎么化开
家庭照片异地备份|原始相册在硬盘和云盘各留一份，测试过恢复。|手机丢了以前拍的那些图还能找得回来吗
钢琴节拍训练|练习慢速分手弹奏，使用节拍器后再合手。|两只手一起弹就跟不上拍子
窗户隔音改造|讨论了临街卧室换夹胶玻璃及密封条的效果。|晚上外面车来车往太吵了怎么挡住声音
停车场月卡续费|小区车位到期前可在物业小程序缴费。|地下车库包月在哪儿交钱
烤箱预热与温差|用温度计核对实际温度，蛋糕上色过深时调低上火。|做蛋糕表面总是先糊里面还没熟
跑步鞋尺码选择|长距离运动后脚部会肿胀，鞋头预留约一指。|半马穿的那双是不是该买大半号
地铁换乘线路|比较两条通勤路线的站内步行时间与拥挤程度。|上班坐轨道交通在哪站转车最快
护照到期换发|出入境大厅预约，准备旧证件和近期照片。|出国的本子快过期了去哪儿办新的`.split('\n').map(line => line.split('|'))

const unrelated = [
  '解释二进制和十六进制', '今年的流星雨在哪天', '给这封邮件润色', '小孩学游泳先练什么',
  '蓝牙音箱延迟很高', '浅烘咖啡怎么冲', '一道简单的概率题', '发票抬头填什么',
  '怎么学习法语发音', '蓝莓可以放多久', '帮我规划一次海边旅行', '眼镜起雾怎么办',
  '写个关于月亮的短诗', '彩色打印文档总是偏红', '古代用什么计算时间', '压缩文件如何解开',
  '电脑上怎么关掉自动更新', '买房的首付款一般占多少', '雨天开车视线不清', '客厅的空调不制冷',
  '怎么做免烤的甜点', '相机曝光时间设置', '公司每年体检能报销吗', '听音乐用哪种串流服务',
]
const folder = path.resolve(process.argv.slice(2).find(s => !s.startsWith('--')) ?? path.join(import.meta.dirname, '../plugin'))
const now = Date.UTC(2026, 11, 26)
const base = { projectKey: 'daily', origin: 'user', lastTurn: null, state: 'ready' }
const notes = topics.map(([title, summary], i) => ({
  id: 'd' + i, title, summary, project: 'daily', at: now - (i + 1) * 3600000, turn: 1, dirty: false, tries: 0,
}))
const plugin = loadPlugin(folder, {
  now, settings: { onlyRelated: process.argv.includes('--strict') }, sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
  storage: { state: { notes: Object.fromEntries(notes.map(n => [n.id, n])), projects: { daily: 'daily' } } },
})
const queries = []
let query = 0
async function find(text) {
  const id = 'ask' + query++
  const result = await plugin.hook('session.beforeSend', { sessionId: id, session: { ...base, id }, text })
  const hint = result?.attach[0].text ?? ''
  return { ids: [...hint.matchAll(/id: (d\d+)/g)].map(m => m[1]), detail: notes.some(n => hint.includes(n.summary)) }
}
let top1 = 0, top2 = 0, wrongOnly = 0, falseHints = 0, falseDetails = 0
for (const [i, [, , question]] of topics.entries()) {
  const { ids } = await find(question)
  queries.push({ text: question, target: notes[i].id, kind: 'target', ids })
  if (ids[0] === notes[i].id) top1++
  if (ids.includes(notes[i].id)) top2++
  else if (ids.length) wrongOnly++
}
for (const text of unrelated) {
  const { ids, detail } = await find(text)
  queries.push({ text, kind: 'fresh', ids })
  if (ids.length) falseHints++
  if (detail) falseDetails++
}
console.log(JSON.stringify(process.argv.includes('--cases') ? { notes, queries } : { questions: topics.length, top1, top2, wrongOnly, unrelated: unrelated.length, falseHints, falseDetails }))
