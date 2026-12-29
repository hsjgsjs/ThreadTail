// One project with work, shop and everyday matters side by side, filled to the default limit of 30 chats.
// Fictional throughout, no live data. Every label says what a reader would expect, not what 2.0.0 did. The groups
// were labelled before the first run. The pairs of coincidences and some harder questions were added after it,
// also labelled first, because single words turned out not to show the fault.
// title | summary | keywords
import { NOW } from '../recall-data.mjs'

const rows = `移动版更新提示|旧客户端启动时弹出升级说明，跳过一次不影响下单，第二次起必须升级。|强制升级, 旧客户端, 跳过升级, 弹窗说明
停机维护影响范围|周三凌晨停机两小时，下单和退款不可用，已贴公告。|维护公告, 暂停下单, 凌晨停服
Grafana 看板空白|数据源令牌过期后面板全空，换了只读令牌，并加了到期提醒。|监控没数据, 图表不显示, 令牌过期
Nginx 反向代理超时|上传大图时网关六十秒断开，代理读取超时改为三百秒。|网关 504, 传图失败, 上传中断
Figma 组件改名|按钮组件统一加前缀后，旧稿里的实例全部失联，已用映射表批量换绑。|设计稿组件丢失, 实例断开, 批量替换
Notion 同步漏页|夜间任务只拉了前一百页，已补上翻页游标。|文档不全, 分页, 只同步一部分
对账单导出乱码|财务用表格软件打开时中文变成问号，已在文件开头写入编码标记。|中文问号, 编码, 打开是乱字
优惠码重复使用|同一个码被两个账号先后核销，核销时改为加行锁。|一码多用, 被薅, 并发核销
图片上传方向颠倒|手机竖拍的照片显示成横的，读取拍摄方向后再旋转。|照片横过来, 拍照角度, EXIF
深夜推送打扰|夜里也会发促销通知，已加免打扰时段，早八点后补发。|半夜收到通知, 免打扰, 定时发送
门店排班表冲突|两位店员同时被排到早班，保存前增加了重叠检查。|班次撞了, 重复排班, 店员时间
会员积分清零争议|年底清零没有提前通知，决定延后一个月并补发短信。|积分没了, 过期规则, 投诉
冷链箱温度报警|运输途中超过八度却没响，传感器换了电池并缩短上报间隔。|保温箱, 温度过高, 没报警
面团冷藏发酵时间|夏天室温高，整形后放冷藏十二小时，口感更稳定。|隔夜发酵, 面包, 冰箱
门口招牌换灯|原来的灯管有一截不亮，改用暖白灯带，等物业审批。|招牌不亮, 灯箱, 店招
咖啡机除垢|出水变慢，用柠檬酸循环两遍后恢复，计划每月一次。|水流小, 水垢, 清洗机器
员工体检安排|健康证下月到期，预约了周六上午的集体体检。|健康证, 过期, 预约体检
仓库漏雨|屋顶接缝渗水，纸箱搬到二楼，房东答应月底前补防水。|屋顶滴水, 货物受潮, 找房东
团建露营清单|定了两顶帐篷和一个炉子，天气不好就改到室内。|户外活动, 帐篷, 备用计划
短视频开头改版|前三秒没有产品镜头，完播率低，改成先切开面包再出标题。|完播率, 开头不吸引人, 剪辑
客服话术整理|退款类问题统一先致歉再给处理时限，去掉了口头禅。|怎么回复顾客, 退款回复, 语气
开业海报配色|主色从橙改为墨绿，印刷样偏暗，准备提亮一成再打样。|颜色太暗, 印刷色差, 打样
供应商发票缺税号|四张票没有税号，已退回重开，等对方快递。|开错票, 重开发票, 报销
食材采购比价|黄油两家差价大，先小批试用便宜的那家。|原料价格, 换供应商, 黄油
地图定位偏移|门店坐标差了两条街，换成国内坐标系后对上。|导航找不到店, 坐标系, 位置不准
语音播报断句|叫号时把两位数拆开念，已在数字之间去掉停顿。|念错号码, 叫号, 语音合成
班会议程模板|每周一早上十分钟，只过三件事，缺货、投诉和排班。|晨会, 开会流程, 每周例会
Docker 镜像体积|构建产物混进了测试素材，忽略后从两个多 G 降到三百兆。|镜像太大, 拉取慢, 瘦身
Redis 连接数打满|活动时连接没有归还，改为复用连接池并限制上限。|缓存连不上, 连接泄漏, 连接池
Redis 排行榜重算|每日榜单零点清空时出现空窗，改成先写新榜再切换。|榜单空白, 零点, 切换榜单`.split('\n').map(line => line.split('|'))

const HOUR = 3_600_000
const notes = rows.map(([title, summary, words], i) => ({
  id: 'm' + i, title, summary, words, project: 'shop', at: NOW - (i + 1) * 5 * HOUR, turn: 1, dirty: false, tries: 0,
}))

/**
 * What each group is for, and what may be delivered:
 *   silent  nothing. The question has nothing to do with any note. After the bar are the notes that
 *           share the misleading word. Classic matching must at least not fall for those.
 *   bare    a title and ID at most. Whatever is found may be another matter, so no summary goes along.
 *   due     the target with its summary. The question restates one matter and fits no other.
 *   found   the target. Whether its summary goes along is left to the plugin, and only reported.
 * With `scored`, the engine has to be asked. Silence or a missing summary would prove nothing about it otherwise.
 */
const groups = {
  // An everyday word that a note happens to contain.
  '普通词': { rule: 'silent', scored: true, of: `睡前喝茶对睡眠有影响吗|0 1
汇率波动会影响哪些行业|0 1
近视会影响考飞行员吗|0 1
熬夜影响记忆力吗|0 1` },
  // Two characters that meet at a word boundary. "移动版|更新" is not about any "版更".
  '跨词': { rule: 'silent', scored: true, of: `这两种排版更适合手机看吗|0
精装版更值得收藏吗|0
新出的那版更好听吗|0
这块手表冲水会坏吗|10
祖传方子治咳嗽靠谱吗|8
工体附近有什么好吃的|16` },
  // Both in one note. Two coincidences are no better evidence than one.
  '两处巧合': { rule: 'silent', scored: true, of: `哪种排版更影响阅读速度|0
精装版更贵会影响销量吗|0
原声版更好听，会影响票房吗|0
胶片版更有味道，但冲洗影响画质吗|0` },
  '同词异题': { rule: 'bare', of: `Grafana 和 Kibana 哪个好学
Docker 和虚拟机有什么区别
Figma 怎么画圆角矩形
Notion 里怎么插入日历
Redis 的有序集合是什么
求 x 平方在零到一上的积分
推荐一道家常招牌菜
家用咖啡机买哪种好
新手露营要买哪些装备
朋友开业送什么花合适
停机坪的维护费会影响机票价格吗
冷藏车限行时间是几点到几点
手机图片上传到云盘怎么备份` },
  // The same object with another request. The old summary would answer the wrong question.
  '错题': { rule: 'bare', scored: true, of: `优惠码能不能打印在小票上
冷链箱报废了怎么处理
对账单要寄到哪个地址
门口招牌被风吹掉了赔多少
图片上传后颜色变淡了
会员积分能不能转给别人
语音播报换成方言行不行
仓库的租金今年涨了多少
客服话术培训请谁来讲
开业海报贴在哪里合适` },
  // Two notes fit equally well.
  '歧义': { rule: 'bare', of: `Redis 又出问题了
退款那边又有人来问
排班的事再看一下
令牌又过期了还是健康证过期了
有人提到 Grafana` },
  // A technical name and a word or two. A note has that name, so the model should have a say, although the
  // Chinese part alone would be too short to compare.
  '专名短问': { rule: 'found', scored: true, of: `Nginx 老断|3
Notion 少页|5
Docker 拉不动|27
Grafana 全白|2
Figma 实例丢了|4
Redis 榜单空了|29` },
  // Said in the words of the note.
  '原词复述': { rule: 'due', scored: true, of: `对账单导出乱码又来了，中文全是问号|6
门店排班表冲突，两位店员又被排到同一个早班|10
优惠码重复使用的行锁改动上线了吗|7
地图定位偏移，门店坐标还是差两条街|24
咖啡机除垢用的柠檬酸要循环几遍|15` },
  // Said in other words, but only one note can be meant.
  '换词单义': { rule: 'found', scored: true, of: `手机竖着拍的照片传上去全躺倒了|8
保温箱路上都热过头了，怎么一声没响|12
半夜还在给顾客发促销，能不能别吵人|9
顾客跟着导航走，总是停在隔了两条街的地方|24
屋顶又滴水，箱子里的货都湿了|17
叫号的时候把二十三念成了二和三|25
两个人拿同一个优惠码都抵扣成功了|7
财务打开导出的账单，汉字都成了问号|6` },
  '无关': { rule: 'silent', of: `vim 怎么退出
ffmpeg 转码
写一首关于秋天的短诗
怎么教孩子认时钟
推荐几部悬疑电影
解释一下什么是复利` },
}

const queries = Object.entries(groups).flatMap(([kind, { rule, scored = false, of }]) => of.split('\n').map(line => {
  const [text, note] = line.split('|')
  const ids = note ? note.split(' ').map(n => 'm' + n) : []
  return { text, kind, rule, scored, target: rule === 'silent' ? null : ids[0] ?? null, traps: rule === 'silent' ? ids : [] }
}))

export const mixed = { notes, queries }
