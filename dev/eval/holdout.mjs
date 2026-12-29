// Labels written before the enhanced-mode rules of 2.0.0 were settled, and not used to choose their limits.
// One rule was checked against it later: two short scraps of a summary no longer share its details. So it
// is no longer unseen. Write a new set for the next change. Reported apart from the tuned sets. Fictional clinic, travel and campus projects, no live data.
// title | summary | keywords | the same matter in other words | another task in the same field
import { NOW } from '../recall-data.mjs'

const rows = `挂号短信延迟|患者预约后十几分钟才收到短信，已把发送改为独立队列。|通知来得太晚, 半天没收到提醒, 消息队列, 短信网关|病人说约好了号，手机过了好久才响|短信模板里能不能放链接
候诊大屏排序错乱|过号重排的患者插到了最前面，已按签到时间重新排序。|叫号顺序不对, 有人插队, 队列优先级, 签到时间|墙上那块屏幕叫人的先后不对劲|候诊区要放几把椅子
处方打印缺最后一行|药品超过八种时末行被裁掉，已缩小行距并分页。|单子没打全, 少了一种药, 打印边距, 分页|药单纸上老是少印一样东西|打印机换哪个牌子的墨盒
医生排班冲突检测|同一医生可被排到两个诊室，保存时增加了时段重叠校验。|一个人排了两个地方, 时间撞了, 时段重叠, 排班校验|王大夫周三上午同时出现在两间屋|怎么给医生统计加班时长
病历附件上传失败|手机拍的检查单超过五兆会报错，已改为上传前压缩。|照片传不上去, 图片太大, 压缩, 文件大小限制|拍了化验单发不上来，一直提示出错|病历要保存多少年
医保结算金额不符|小数进位方式与平台不同，差一分钱，已改用整数分计算。|对账差一分, 钱对不上, 四舍五入, 金额精度|月底对账总是差那么一两分钱|医保卡丢了怎么补办
行程单导出排版|导出的行程文档在手机上换行混乱，已改为固定宽度模板。|手机看很乱, 格式跑了, PDF 模板, 响应式|客人在手机里打开日程表，字全挤成一团|写一段海岛旅行的宣传文案
机票改期漏通知|航班变动后只更新了后台，没有告诉旅客，已补推送。|客人白跑一趟, 没人通知, 航变, 消息推送|航空公司换了起飞时间，游客跑到机场才知道|去北海道几月份最合适
酒店库存同步延迟|两个渠道同时卖出最后一间房，准备改为下单时锁房。|一间房卖给两个人, 超订, 库存锁, 渠道同步|两拨客人到店发现订的是同一个房间|酒店早餐一般几点结束
签证进度查询|每天要人工登录使馆网站看状态，计划定时抓取并提醒。|不知道办到哪了, 天天去刷新, 定时任务, 状态提醒|每天都要一个个去看使馆批下来没有|护照照片有什么要求
导游评分异常|未出行的订单也能打分，已限制行程结束后才可评价。|没去也能给差评, 恶意打分, 评价权限, 订单状态|还没出发就有人给领队打了一星|怎么培训新来的导游
多币种报价误差|汇率每天只更新一次，下午报价偏低，准备改为每小时刷新。|报价亏了, 汇率不准, 外币换算, 刷新频率|下午给外国客人报的价总是亏一点|出国换多少现金够用
选课系统排队|开放选课时服务器撑不住，已加入虚拟排队和限额放行。|一到点就打不开, 抢课卡死, 高并发, 限流|每学期抢课那天网站就瘫了|大一应该先修哪些课
成绩单盖章流程|学生要跑三个办公室，计划改成电子签章。|盖个章跑断腿, 手续太多, 电子签章, 审批流程|为了一张纸要来回跑好几个部门|成绩不理想怎么跟家里说
宿舍报修状态不更新|维修完成后页面仍显示处理中，回调接口漏了签名校验。|修好了还显示没修, 状态没变, 回调, 工单|水管早就弄好了，系统里还挂着待处理|宿舍怎么布置比较温馨
图书馆座位占用|预约后不来的人太多，准备十五分钟未签到自动释放。|占着位置不来, 没地方坐, 自动释放, 签到|自习室明明空着却显示都被订了|图书馆可以带饮料进去吗
校车定位漂移|隧道里定位跳到马路对面，准备加入路线吸附。|车的位置乱跳, 地图不准, GPS, 轨迹纠偏|等车时看地图上的小车一会儿东一会儿西|校车司机需要什么驾照
食堂结算排长队|刷脸识别太慢，中午高峰改用双通道并预加载名单。|吃饭等太久, 刷脸卡, 高峰期, 本地缓存|中午打完饭光付钱就要等十分钟|食堂阿姨手抖怎么办`.split('\n').map(line => line.split('|'))

const HOUR = 3_600_000
const notes = rows.map(([title, summary, words], i) => ({
  id: 'h' + i, title, summary, words, project: 'shop', at: NOW - (i + 1) * 5 * HOUR, turn: 1, dirty: false, tries: 0,
}))

// Nothing here is about the notes. Some share a word or a technical name with one.
const unrelated = [
  'git 怎么回退', 'tmux 如何分屏', '帮我想三个周末菜谱', '夏天阳台种什么花', '给奶奶写一段寿宴祝词', '跳绳多久能瘦',
  '用一句话解释通货膨胀', '猫为什么喜欢纸箱', 'nginx 怎么重启', '适合新手的水彩颜料', '孩子换牙要注意什么', '讲一个关于灯塔的故事',
]
// The user only passes on that a subject came up. There is nothing to look up yet.
const bare = [
  '前台在问咱们发的短信', '有同事提到选课系统', '老板刚才问起酒店库存', '家长群里聊到校车', '财务来问医保结算',
]
// The same subjects with an actual question or symptom.
const asked = [
  ['h0', '前台在问短信怎么总是晚到'], ['h12', '有同事提到选课系统一开放就打不开'], ['h8', '老板问起酒店库存为什么会卖重'],
  ['h16', '家长群里都在问校车的位置怎么乱跳'], ['h5', '财务来问医保结算差一分钱是哪里的问题'],
]
// Plain literal references. A reliable match must survive whatever the model thinks of it.
const literal = [
  ['h2', '处方打印最后一行又缺了'], ['h3', '医生排班冲突检测要不要算上夜班'], ['h9', '签证进度查询改成每小时一次'],
  ['h13', '成绩单盖章流程还差哪一步'], ['h15', '图书馆座位占用的释放时间改成二十分钟'], ['h17', '食堂结算排长队的双通道方案继续细化'],
]

export const holdout = {
  notes,
  queries: [
    ...rows.map((r, i) => ({ text: r[3], target: 'h' + i, kind: 'target' })),
    ...rows.map(r => ({ text: r[4], target: null, kind: 'near' })),
    ...unrelated.map(text => ({ text, target: null, kind: 'fresh' })),
    ...bare.map(text => ({ text, target: null, kind: 'bare' })),
    ...asked.map(([target, text]) => ({ text, target, kind: 'asked' })),
    ...literal.map(([target, text]) => ({ text, target, kind: 'literal' })),
  ],
}
