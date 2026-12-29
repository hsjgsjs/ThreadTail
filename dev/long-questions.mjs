// Long everyday questions share stray words with old notes. How often does that alone bring a
// hint, and how often does the hint claim to be directly relevant or carry a summary?
// Fictional questions. The first set was used to settle the rule. The second, with old topics put in
// other words, was written before it was run and only checks it. Uses the notes of recall.mjs.
// No external model access.
//   node dev/long-questions.mjs [plugin folder] [--list]
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { loadPlugin } from '../vendor/plugin-api/testing.mjs'

const HERE = import.meta.dirname
const NOW = Date.UTC(2026, 11, 26)
const UNRELATED = [`很多人用前沿的大模型做游戏移植和底层工具的反编译，不是有安全审核吗，为什么还是可以做，审核到底拦的是什么
我在连接局域网里另一台机器的 ssh 时初始延迟很大，有可能是链路走了虚拟组网，网络环境比较复杂，应该怎么一步步排查
想买一台轻薄本平时写代码和剪视频，预算八千左右，屏幕和续航哪个更重要，核显够不够用
帮我比较一下几种消息队列的优缺点，我们团队只有三个人，每天大概几百万条消息，希望运维简单一点
公司准备把单体应用拆成微服务，领导让我写一份评估，主要列出风险、成本和时间安排，应该从哪里写起
最近想学一门新的编程语言，Go 和 Rust 在写命令行工具和后端服务时分别适合什么场景，学习曲线差多少
手机相册里有几千张重复的照片，想在电脑上批量找出来删掉，有没有开源的工具，最好支持按相似度比较
打算给家里装一套监控，要能在外面用手机看，录像存在本地不上传云端，大概需要哪些设备
用 Python 写了一个爬虫，抓下来的网页要按段落切分再做向量检索，切多长比较合适，要不要重叠
准备面试后端岗位，想系统复习一下操作系统和计算机网络，每天能抽两个小时，怎么安排一个月的计划
我想把一个老的桌面程序改成网页版，原来的界面是用 Qt 写的，逻辑和界面混在一起，应该先重构还是直接重写
请解释一下 Kubernetes 里面的 Service 和 Ingress 有什么不同，最好结合一个有登录页和后台的网站举例
团队的代码评审总是拖很久，大家都说忙，有没有办法用工具自动检查一部分，让人只看重要的地方
我的显卡是去年买的，跑本地大模型时显存经常不够，量化到四位以后质量下降明显吗，有什么折中的办法
想给开源项目写一份贡献指南，说明怎么提交问题、怎么跑测试、怎么发版本，有没有写得好的例子可以参考
朋友的小店想做一个简单的会员系统，能记录积分和生日，最好不用自己租服务器，有没有现成的方案
夏天出差去广州一周，酒店附近想找适合跑步的路线，早上六点左右出门，要避开车多的地方
家里老人想学用智能手机，主要是视频通话和看病挂号，怎么设置能让字大一些，又不容易误点广告
想了解一下数据库的隔离级别，可重复读和读已提交在实际项目里应该怎么选，各自会遇到什么现象
刚接手一个没有文档的旧仓库，构建脚本也跑不通，怎么让 AI 帮我快速弄清楚目录结构和主要流程`,
`孩子下学期要转学，需要准备哪些证明材料，两个学校之间的手续谁先办，听说还要登录教育局网站预约，有没有人办过
想把家里的旧电视改成相框循环播放照片，电视没有联网功能，只有一个 USB 接口，买什么盒子比较合适
帮我写一份产品周报的模板，要包含本周进展、下周计划、风险和需要协调的事项，语气正式一点但不要太长
我们打算用大模型自动给客服对话打标签，标签大概有三十种，先用提示词还是直接微调，怎么评估准不准
楼上邻居半夜总有拖椅子的声音，沟通过几次没有效果，物业也不管，有什么合法又不伤和气的处理办法
解释一下为什么浮点数相加会有误差，在做金额计算的时候应该用什么类型，各个语言里的做法有什么不同
准备给博客换一个静态站点生成器，文章有五百多篇，想保留原来的链接，迁移时要注意哪些地方
我想训练自己早起，试过很多次都坚持不了一周，晚上又总忍不住刷手机，有没有比较实际的办法
公司让每个人写年终总结，我这一年主要在做维护和救火，没有什么亮点，应该怎么写才显得有价值
想做一个命令行工具把多个仓库的提交记录汇总成日报，用什么语言写起来最快，怎么处理不同的时区
周末打算带父母去古镇玩两天，他们腿脚不太好，不能走太多路，住宿和交通怎么安排比较轻松
新买的扫地机器人总是卡在地毯边上，建图也不准，是需要重新设置禁区还是产品本身有问题
帮我看看这段话有没有语病，顺便改得更口语一些，是要发在朋友圈的，别太像广告，控制在一百字以内
最近在学摄影，晚上拍出来的照片噪点特别多，是不是镜头光圈不够大，入门阶段值得换一支镜头吗`].map(set => set.split('\n'))
const RELATED = [`A1|客户又来反馈说从后台导出的表格用 Excel 打开以后中文全部变成乱码，我记得之前处理过一次，帮我看看是不是又改回去了
A4|今天客服收到两个投诉，说支付宝付款以后同一个订单被处理了两遍，麻烦查一下支付回调那边的幂等是不是失效了
A5|最近发布越来越慢，构建机说拉取 Docker 镜像要好几分钟，之前做过一次瘦身，看看体积是不是又涨回来了
B1|监控显示 Node 服务的内存还是一直在涨，大概两三天就会被系统杀掉，之前那次内存泄漏排查的结论是什么
B4|有用户说上传两个 G 的视频到一半断网以后不能接着传，我们的分片上传不是支持断点续传吗，帮我看看
B7|客服反馈聊天窗口又开始频繁掉线，WebSocket 的心跳间隔是不是设得太长了，帮我把重连逻辑再检查一遍
A9|运营想让商品搜索除了拼音首字母以外还能容忍打错字，先看看现在拼音索引是怎么做的再给个方案
B11|下周有秒杀活动，老板很担心库存又变成负数，帮我确认一下扣减库存的脚本在高并发下还有没有漏洞
C2|卧室的信号还是只有一格，路由器已经挪到客厅中间了，接下来是加一个子节点还是直接换一台新的比较划算
C6|机械键盘清洁以后好了几天，现在按一下又会出来两个字母，是不是只能换轴了，换轴需要准备什么工具
C11|冰箱冷藏室后壁又结了一层厚冰，上次化冰以后只管用了一个月，是不是排水孔又堵了，要不要叫师傅上门
C8|阳台的番茄开了很多花就是不结果，摇花也试过了没什么用，是不是盆太小或者肥料不对，帮我分析一下`,
`A0|昨晚日志里看到同一个地址一分钟内试了几百次密码，我们不是已经限制过次数了吗，帮我查一下为什么没有挡住
A2|换了新电脑以后本地的数据库怎么都起不来，提示 5432 已经被别的程序占用，项目里默认应该用哪个端口，配置写在哪里
A3|有用户说手机上打开商品列表要等好几秒才看得到东西，图片是不是一次性全部加载了，帮我把首屏再优化一下
A7|流水线最近又开始随机变红，重跑一次就好了，看起来和运行机器所在的时区有关，帮我找一下是哪个用例
A8|用户说没登录的时候加进去的商品，登录以后就不见了，按理说应该把本地保存的和账号里的合并起来才对
A10|新注册的用户还是有不少人说收不到验证信，去垃圾箱里才能找到，发信域名的 DKIM 记录要不要重新检查
B3|财务要导两年前的历史订单，结果查询跑了半分钟还没出来，旧数据是不是已经归档到别的地方了
B5|日本那边的同事说页面上的日期和货币格式不对，有几处文案还是中文，帮我把漏掉的翻译都找出来
B6|运营问满减和折扣同时用的时候到底先算哪个，用户最多能叠几张，帮我整理成一段话发给客服
B9|前端同事又在群里问某个接口返回什么字段，我们不是能从代码自动生成说明吗，是不是没有更新
B10|排查线上问题时发现日志里还是能看到完整的手机号，统一打码的逻辑是不是漏掉了某个新加的服务
C4|今年报税的时候房贷和父母的赡养费都想申报，两个人都有工资，应该分别填在谁那里比较划算
C7|明年春天计划去日本自由行，工作刚换了三个月，银行流水不太够，申请的时候会不会被拒
C9|笔记本清过灰以后好了一阵，最近一开视频会议风扇又开始狂转，是不是后台又有程序在占用处理器`].map(set => set.split('\n').map(line => line.split('|')))

const folder = path.resolve(process.argv.slice(2).find(s => !s.startsWith('--')) ?? path.join(HERE, '../plugin'))
const { notes } = JSON.parse(execFileSync(process.execPath, [path.join(HERE, 'recall.mjs'), 'all', folder, '--cases'], { encoding: 'utf8', maxBuffer: 1 << 26 }))
const base = { projectKey: 'shop', origin: 'user', lastTurn: null, state: 'ready' }
const ask = async (/** @type {string} */ text) => {
  const plugin = loadPlugin(folder, { now: NOW, settings: { keepDays: 30, keepCount: 100 },
    sessions: notes.map(({ id, title }) => ({ ...base, id, title })),
    storage: { state: { notes: Object.fromEntries(notes.map(n => [n.id, n])), projects: { shop: 'shop' } } } })
  const got = await plugin.hook('session.beforeSend', { sessionId: 'q', session: { ...base, id: 'q', title: null }, text })
  const hint = got?.attach[0].text ?? ''
  return { ids: [...hint.matchAll(/id: (\w+)/g)].map(m => m[1]), sure: hint.includes('可能直接相关'), detail: notes.some(n => n.summary && hint.includes(n.summary)) }
}
const count = (list, test) => list.filter(test).length
for (const [i, unrelated] of UNRELATED.entries()) {
  const apart = [], asked = []
  for (const text of unrelated) apart.push({ text, ...await ask(text) })
  for (const [target, text] of RELATED[i]) asked.push({ target, text, ...await ask(text) })
  if (process.argv.includes('--list')) for (const r of [...apart, ...asked]) console.log(r.target ?? '-', r.ids.join(',') || 'none', r.sure ? 'sure' : '', r.detail ? 'detail' : '', r.text.slice(0, 30))
  console.log(JSON.stringify({
    set: i + 1, unrelated: apart.length, hinted: count(apart, r => r.ids.length), sure: count(apart, r => r.sure), details: count(apart, r => r.detail),
    related: asked.length, found: count(asked, r => r.ids.includes(r.target)), top1: count(asked, r => r.ids[0] === r.target),
    foundSure: count(asked, r => r.sure && r.ids.includes(r.target)), foundDetails: count(asked, r => r.detail && r.ids.includes(r.target)),
  }))
}
