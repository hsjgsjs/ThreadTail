// Independent synthetic paraphrases for the short-title experiment. No keyword generation.
// Each note has one intended paraphrase and one same-domain request with a different goal.
import path from 'node:path'
import assert from 'node:assert/strict'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const rows = `外接显示器合盖黑屏|插上电源并设置主屏后，再测试便携电脑的显示输出。|笔记本盖起来接的屏就不亮了|外接显示器怎么校准颜色
台式机开机自检蜂鸣|主板报警时需对照厂商文档确认含义。|按下电源机箱里一直嘀嘀响|主板的电池什么时候更换
网页表单重复提交|保存时先禁用按钮，等服务器返回后再允许操作。|连续点两遍确定就多出两条记录|网页表单如何自动填充地址
应用通知角标清除|在桌面长按图标，核对未读消息数和系统提醒设置。|软件右上角红色的小数字怎么去掉|通知声音可以自定义吗
手表运动轨迹偏移|高楼附近定位精度不足，准备开启双频卫星。|跑完步地图上的路线穿过了楼房|运动手表如何播放音乐
虚拟机剪贴板共享|来宾工具装好后要启用双向复制功能。|宿主电脑复制的文字粘不到虚拟系统里|虚拟机怎么增加硬盘容量
内网域名解析失败|办公室服务仅能通过地址访问，已排查本地缓存。|公司的网站用名字进不去但敲 IP 就行|域名续费可以换平台吗
蓝牙手柄按键映射|控制器的确认与取消互换，先在客户端更改布局。|游戏手柄上两个键的功能反了|手柄充电的时候灯什么颜色
电子书排版错乱|导入阅读器后段落挤在一起，请先检查样式表。|书传到墨水屏上行距变得很奇怪|电子书怎么加封面
网盘同步文件冲突|多台设备分别编辑了同一份文稿，需要保留两份再比较。|两台机器改完云端出现好几个副本|网盘分享链接能有效多久
打车发票合并开具|行程结束后按月份批量勾选订单报销。|这几趟车费能放到一张票上吗|打车能预约明天早上吗
快递地址填错拦截|商家已经发货，联系承运方申请改派。|包裹寄到老家了能半路改收件地点吗|快递面单怎么打印
雨伞骨架折断修复|大风时支撑杆弯曲，量好尺寸后配替换件。|伞被吹翻以后里面的铁条断了|下雨天伞面发霉怎么清洗
运动水壶密封圈漏水|倒置后液体从瓶盖缝隙流出，检查橡胶垫。|装在包里的杯子横过来就会渗出来|杯子里的茶渍怎么去掉
中性笔断墨|笔尖有气泡，准备换芯测试。|写几个字就不出水要甩一下才行|中性笔弄到衣服上怎么办
自行车链条脱落|变速时齿轮附近出现跳齿，检查张力。|骑车一换挡链子就掉下来了|自行车座椅调到多高
卧室纱窗防蚊|窗框边缘有空隙，尝试贴密封毛条。|晚上开窗小飞虫还是往屋里钻|卧室窗帘怎么搭配
小区门禁卡失灵|感应区读不到凭证，需要去物业重新授权。|楼下大门刷半天卡也进不去|小区里装充电桩要找谁
面包发酵不足|室温低，等面团膨胀到原先两倍再整形。|揉好的面放了一下午也没变大|面包放几天会坏
切花保鲜换水|剪掉腐烂的茎部，清洁容器并放阴凉处。|买回来的那束花怎么养能晚点蔫|花瓶选陶瓷还是透明的
燃气账单估算|根据表上两次读数之差及阶梯价格核对本月用量。|这个月家里用了多少方气该交多少钱|燃气报警器装在哪里
幼犬定点排便训练|饭后引导到指定位置，及时给予奖励。|怎么教小狗只在垫子上上厕所|狗狗每天要出去遛几次
舞台摄影快门速度|拍摄表演时动作模糊，允许适当提高感光度。|演出时拍跳舞的人总是糊成一片|相机三脚架买哪款
旅行箱密码锁卡住|拉链头不能弹开，联系品牌售后处理。|箱子号码对了还是打不开|行李箱轮子能自己更换吗`.split('\n').map(line => line.split('|'))
assert.equal(rows.length, 24)
assert.ok(rows.every(r => r.length === 4))
const folder = path.resolve(process.argv.slice(2).find(s => !s.startsWith('--')) ?? path.join(import.meta.dirname, '../plugin'))
const now = Date.UTC(2026, 11, 26)
const project = 'sample'
const base = { projectKey: project, origin: 'user', state: 'ready', lastTurn: null }
const notes = rows.map(([title, summary], i) => ({
  id: 'p' + i, title, summary: process.argv.includes('--titles') ? '' : summary,
  project, at: now - (i + 1) * 3600000, turn: 1, dirty: false, tries: 0,
}))
const plugin = loadPlugin(folder, {
  now, sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
  storage: { state: { projects: { sample: 'sample' }, notes: Object.fromEntries(notes.map(n => [n.id, n])) } },
  sessionsRead: () => { throw Error('Unexpected content read') },
})
const stats = { targets: rows.length, top1: 0, found: 0, wrongOnly: 0, near: 0, wrongDetails: 0 }
const queries = []
for (const [i, [, , ask, near]] of rows.entries()) {
  for (const [text, target] of [[ask, notes[i].id], [near, undefined]]) {
    const id = 'q' + queries.length
    const result = await plugin.hook('session.beforeSend', { sessionId: id, session: { ...base, id }, text })
    const hint = result?.attach[0].text ?? ''
    const ids = [...hint.matchAll(/id: (p\d+)/g)].map(m => m[1])
    if (target) {
      if (ids[0] === target) stats.top1++
      if (ids.includes(target)) stats.found++
      else if (ids.length) stats.wrongOnly++
    } else if (hint) stats.near++
    if (notes.some(n => n.summary && n.id !== target && hint.includes(n.summary))) stats.wrongDetails++
    queries.push({ text, target, ids, kind: target ? 'target' : 'near' })
  }
}
assert.equal(plugin.questions.length, 0)
console.log(JSON.stringify(process.argv.includes('--cases') ? { notes, queries } : stats))
