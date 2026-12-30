// Fictional project. The BSD note shares scattered characters with counting
// puzzles but has no subject in common with them. Keep 28 candidates even at
// the default retention window. No real questions or session data.
import { NOW, corpus } from '../recall-data.mjs'

const notes = [
  { id: 'bsd', title: 'BSD 系统的现状', summary: '拿各个分支的项目活动、提交数据、图形支持和证书更新做对比，说明目前的使用情况。',
    words: '活跃程度 统计数字 目前维护 项目发展 图形界面 不同分支 开源许可' },
  { id: 'sleep', title: '安眠药能否长期服用', summary: '讨论睡眠障碍的治疗，记录复诊问题。', words: '失眠 用药 睡不着' },
  { id: 'fossil', title: '恐龙消失的原因', summary: '比较小行星撞击和火山喷发两种解释。', words: '白垩纪 大灭绝 化石 陨石' },
  ...corpus('words').slice(0, 25),
].map((n, i) => ({ turn: 1, dirty: false, tries: 0, ...n, project: 'shop', at: NOW - (i + 1) * 3600000 }))

export const puzzles = {
  notes,
  queries: [
    { text: '盒子里放着三种形状的糖果，数量分别为五块八块和十块，最少要取多少块才能保证有两块相同？', target: null },
    { text: '活动中有不同形状的糖果，每次只能取一颗，要求保证拿到同一种颜色的糖，最少要取多少颗？', target: null },
    { text: '桌面上目前有三种不同形状的糖果，数量各不相同，至少要拿多少颗才能保证两颗颜色相同？', target: null },
    { text: '活动前准备了一盒糖果，按形状分成几类，不同类的数目各不一样，怎样保证拿到两个一样的？', target: null },
    { text: '班级活动要发糖，已知每人拿到的糖果形状各不相同，求证最多能分给多少人？', target: null },
    { text: '彩色糖果装进不透明袋子里，每次从中拿一颗，怎样才能保证手里有三颗同色的？', target: null },
    { text: 'BSD 现在还有人在维护吗', target: 'bsd' },
    { text: '失眠吃的药能一直用吗', target: 'sleep' },
    { text: '恐龙到底是怎么灭绝的', target: 'fossil' },
  ],
}
