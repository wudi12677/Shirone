---
title: Linux 三剑客练习指南
published: 2026-12-16T10:05:00+08:00
description: grep、sed、awk 常用命令的动手练习，附测试文件与典型场景写法。
tags:
  - Linux
  - 运维
  - 学习笔记
category: 学习笔记
---

## 准备测试文件

```bash
cat > re.txt << 'EOF'
I am oldboy teacher!
I teach linux.

I like badminton ball ,billiard ball and chinese chess!
my blog is http://oldboy.blog.51cto.com
our site is shturl.cc/Ij1A3j1K2IK3zCy
my qq is 49000448
not 4900000448.

my god ,i am not oldbey,but OLDBOY!
EOF

cat > sed.txt << 'EOF'
101,oldboy,CEO
102,bigbao,CTO
103,李导996,COO
104,yy,CFO
105,feixue,CIO
110,lidao,COCO
EOF

seq 10 > num.txt
```

## 一、grep + 正则练习

### 基础正则

```bash
grep '^my' re.txt          # 以 my 开头
grep '8$' re.txt           # 以 8 结尾
grep -n '^$' re.txt        # 显示空行及行号
grep -v '^$' re.txt        # 排除空行
grep 'oldb.y' re.txt       # oldb + 任意字符 + y
grep '\.$' re.txt          # 以英文点结尾
grep '.*am' re.txt         # 行首到 am 的任意内容
grep '[0-9]' re.txt        # 包含数字
grep '^[mn]' re.txt        # 以 m 或 n 开头
grep '[a-zA-Z]' re.txt     # 包含字母
grep '[^abc]' re.txt       # 包含非 a/b/c 的字符
```

### 扩展正则

```bash
egrep '[0-9]+' re.txt                 # 连续数字串
egrep 'oldboy|linux' re.txt           # 逻辑或
egrep -v '^$|^#' /etc/ssh/sshd_config # 排除空行和注释行
rpm -qa | egrep '(tree|vim|sl)'       # 分组或
egrep '0{3,5}' re.txt                 # 连续 3~5 个 0
echo -e "gd\ngod\ngood" | egrep 'go?d' # gd、god 匹配，good 不匹配
```

## 二、sed 练习

```bash
# 查（-n 取消默认输出）
sed -n '3p' sed.txt           # 第 3 行
sed -n '2,5p' sed.txt         # 第 2~5 行
sed -n '2p;5p' sed.txt        # 第 2 和第 5 行
sed -n '/oldboy/p' sed.txt    # 包含 oldboy 的行
sed -n '/^10/p' sed.txt       # 以 10 开头的行
sed -n '/102/,/105/p' sed.txt # 102 到 105 之间

# 删（默认只输出，不加 -i 不改源文件）
sed '3d' sed.txt
sed -r '/^$|^#/d' /etc/ssh/sshd_config

# 改：s#查找#替换#g
sed 's#lidao#oldboy#g' sed.txt
sed '3s#李导996#lidao#g' sed.txt      # 只替换第 3 行
sed -i.bak 's#bigbao#xiaobao#g' sed.txt  # 备份为 sed.txt.bak 后修改

# 增：a 后追加 / i 前插入 / c 整行替换
sed '3a 999,test,UFO' sed.txt
sed '3i 999,test,UFO' sed.txt
sed '3c 999,test,UFO' sed.txt

# 后向引用（必须加 -r）
ip a s eth0 | sed -n '3p' | sed -r 's#^.*inet ([0-9.]+)/.*$#\1#g'
sed -r 's#^(.*)(:x.*:)(.*$)#\3\2\1#g' /etc/passwd | head -5
```

> `sed -i` 会真正修改文件，生产环境先不加 `-i` 确认结果。

## 三、awk 练习

```bash
# 取行
awk 'NR==2' sed.txt
awk 'NR>=2 && NR<=4' sed.txt
awk '/oldboy|lidao/' sed.txt

# 取列
ls -l sed.txt | awk '{print $5, $NF}'
awk -F':' '{print $1, $3, $NF}' /etc/passwd | head -5
ip a s eth0 | awk -F'[ /]+' 'NR==3{print $3}'

# 行列混合过滤
awk -F':' '$3>1000 {print $1, $3}' /etc/passwd
awk -F':' '$4 ~ /^[01]/ {print $1, $3, $4}' /etc/passwd | head -5
free | awk '/Swap:/ && $3>0 {print "异常：系统开始占用swap"}'

# 统计计算
awk '{i++} END{print i}' /etc/passwd
awk '{sum=sum+$1} END{print sum}' num.txt   # 1~10 求和 = 55
```

## 四、企业场景综合

```bash
# 过滤配置文件有效内容
egrep -v '^$|^#' /etc/ssh/sshd_config
sed -r '/^$|^#/d' /etc/ssh/sshd_config
awk '!/^$|^#/' /etc/ssh/sshd_config

# 提取所有用户名
awk -F':' '{print $1}' /etc/passwd

# 统计某 IP 在日志中出现次数
grep '192.168.1.1' access.log | wc -l
awk '/192.168.1.1/{i++} END{print i}' access.log

# 批量替换并备份
sed -i.bak 's#old#new#g' *.txt
```

## 五、自测练习

1. 用 grep 找出 `re.txt` 中所有包含数字的行
2. 用 sed 输出删除 `sed.txt` 第 4 行后的结果（不修改源文件）
3. 用 awk 取出 `sed.txt` 第 3 列（职位）并只显示这一列
4. 用 awk 统计 `sed.txt` 一共有多少行
