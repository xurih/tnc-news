-- Expand licensed / government and sector reference sources.
-- Schema uses: feed_url, poll_minutes, category_hint, reuse_policy, sector.

-- Keep unreachable earlier feeds disabled; refresh notes.
UPDATE sources SET enabled = 0, updated_at = datetime('now')
WHERE id IN ('src_cwa_eq', 'src_motc_news', 'src_npa_news', 'src_taipei', 'src_newtaipei', 'src_kaohsiung', 'src_mohw_news')
  AND (feed_url IS NULL OR feed_url = '' OR notes LIKE '%unreachable%');

UPDATE sources SET
  enabled = 1,
  feed_url = 'https://www.cwa.gov.tw/rss/Data/cwa_warning.xml',
  poll_minutes = 15,
  reuse_policy = 'ogdl',
  sector = 'weather',
  retry_max = 3,
  updated_at = datetime('now')
WHERE id = 'src_cwa_warn';

UPDATE sources SET
  enabled = 1,
  feed_url = 'https://www.ey.gov.tw/Page/RSS/48B33CEBCD022496',
  poll_minutes = 30,
  reuse_policy = 'ogdl',
  sector = 'gov',
  updated_at = datetime('now')
WHERE id = 'src_ey_news';

UPDATE sources SET
  enabled = 1,
  feed_url = 'https://www.twse.com.tw/news/newsList',
  kind = 'twse',
  poll_minutes = 45,
  reuse_policy = 'attribution_summary',
  sector = 'finance',
  updated_at = datetime('now')
WHERE id = 'src_twse_news';

-- Weather + national public / OGDL
INSERT OR IGNORE INTO sources (
  id, name, url, license, enabled, notes, created_at, updated_at,
  kind, feed_url, poll_minutes, category_hint, reuse_policy, next_poll_at, max_concurrency, retry_max, sector
) VALUES
('src_cwa_typhoon', '中央氣象署－颱風消息', 'https://www.cwa.gov.tw', '政府資料開放授權條款-第1版', 1, '官方颱風 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.cwa.gov.tw/rss/Data/cwa_typhoon.xml', 20, '即時', 'ogdl', NULL, 1, 3, 'weather'),
('src_cwa_eq2', '中央氣象署－地震報告(新)', 'https://www.cwa.gov.tw', '政府資料開放授權條款-第1版', 1, '地震報告 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.cwa.gov.tw/rss/Data/cwa_earthquake.xml', 15, '即時', 'ogdl', NULL, 1, 3, 'weather'),
('src_pts', '公視新聞網', 'https://news.pts.org.tw', '公開傳播媒體；僅摘要改寫＋標註來源', 1, '公視新聞 RSS', datetime('now'), datetime('now'), 'rss', 'https://news.pts.org.tw/xml/newsfeed.xml', 30, '社會', 'attribution_summary', NULL, 1, 3, 'gov'),
('src_rti', '中央廣播電台', 'https://www.rti.org.tw', '公開傳播媒體；僅摘要改寫＋標註來源', 1, '央廣新聞 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.rti.org.tw/rss', 30, '社會', 'attribution_summary', NULL, 1, 3, 'gov'),
('src_motc_html', '交通部－新聞稿', 'https://www.motc.gov.tw', '政府資料開放授權條款-第1版', 1, '交通部新聞列表 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.motc.gov.tw/ch/home.jsp?id=14&parentpath=0,2', 60, '生活', 'ogdl', NULL, 1, 3, 'traffic'),
('src_moe', '教育部－新聞', 'https://www.edu.tw', '政府資料開放授權條款-第1版', 1, '教育部新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.edu.tw/News.aspx?n=9E7AC85F0796F51B&sms=169B8E91BB755503', 90, '社會', 'ogdl', NULL, 1, 3, 'gov'),
('src_mofa', '外交部－新聞', 'https://www.mofa.gov.tw', '政府資料開放授權條款-第1版', 1, '外交部新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.mofa.gov.tw/News.aspx?n=96&sms=73', 90, '社會', 'ogdl', NULL, 1, 3, 'gov'),
('src_moi', '內政部－新聞', 'https://www.moi.gov.tw', '政府資料開放授權條款-第1版', 1, '內政部新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.moi.gov.tw/News.aspx?n=4&sms=0', 90, '社會', 'ogdl', NULL, 1, 3, 'gov'),
('src_moea', '經濟部－新聞', 'https://www.moea.gov.tw', '政府資料開放授權條款-第1版', 1, '經濟部新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.moea.gov.tw/MNS/populace/news/News.aspx?kind=1&menu_id=40', 90, '生活', 'ogdl', NULL, 1, 3, 'finance'),
('src_ncc', '國家通訊傳播委員會', 'https://www.ncc.gov.tw', '政府資料開放授權條款-第1版', 1, 'NCC 新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.ncc.gov.tw/chinese/news.aspx?site_content_sn=8', 120, '科技', 'ogdl', NULL, 1, 3, 'tech'),
('src_fda', '食藥署－新聞', 'https://www.fda.gov.tw', '政府資料開放授權條款-第1版', 1, '食藥署新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.fda.gov.tw/TC/news.aspx?cid=4', 120, '生活', 'ogdl', NULL, 1, 3, 'gov'),
('src_cdc', '疾管署－新聞', 'https://www.cdc.gov.tw', '政府資料開放授權條款-第1版', 1, '疾管署新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.cdc.gov.tw/Bulletin/List/MmgtmHS-I0S6wnLXTwQtTW', 60, '生活', 'ogdl', NULL, 1, 3, 'gov'),
('src_tra', '台鐵－新聞', 'https://www.railway.gov.tw', '政府資料開放授權條款-第1版', 1, '台鐵新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.railway.gov.tw/tra-tip-web/tip/tip00H/tipH41', 60, '生活', 'ogdl', NULL, 1, 3, 'traffic'),
('src_thsrc', '台灣高鐵－營運訊息', 'https://www.thsrc.com.tw', '公開營運資訊；摘要＋標註', 1, '高鐵營運訊息 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.thsrc.com.tw/ArticleContent/c1b85c23-88d5-4a0e-bbe9-f7aceb21bcfc', 60, '生活', 'attribution_summary', NULL, 1, 3, 'traffic');

-- 22 counties / cities (gov open pages; HTML list collectors)
INSERT OR IGNORE INTO sources (
  id, name, url, license, enabled, notes, created_at, updated_at,
  kind, feed_url, poll_minutes, category_hint, reuse_policy, next_poll_at, max_concurrency, retry_max, sector
) VALUES
('src_city_taipei', '台北市政府－新聞', 'https://www.gov.taipei', '政府資料開放授權條款-第1版', 1, '北市府新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.gov.taipei/News.aspx?n=F07FAC1117050037&sms=72544237BBE4C5F6', 90, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_newtaipei', '新北市政府－新聞', 'https://www.ntpc.gov.tw', '政府資料開放授權條款-第1版', 1, '新北市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.ntpc.gov.tw/ch/home.jsp?id=e8c1a7c0e1e0e0e0', 90, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_taoyuan', '桃園市政府－新聞', 'https://www.tycg.gov.tw', '政府資料開放授權條款-第1版', 1, '桃園市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.tycg.gov.tw/news/', 90, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_taichung', '台中市政府－新聞', 'https://www.taichung.gov.tw', '政府資料開放授權條款-第1版', 1, '台中市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.taichung.gov.tw/19833/19859/', 90, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_tainan', '台南市政府－新聞', 'https://www.tainan.gov.tw', '政府資料開放授權條款-第1版', 1, '台南市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.tainan.gov.tw/News.aspx?n=13371&sms=10001', 90, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_kaohsiung', '高雄市政府－新聞', 'https://www.kcg.gov.tw', '政府資料開放授權條款-第1版', 1, '高雄市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.kcg.gov.tw/News.aspx?n=AF074117A349433C&sms=57541FB896BFCC97', 90, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_keelung', '基隆市政府－新聞', 'https://www.klcg.gov.tw', '政府資料開放授權條款-第1版', 0, '基隆市（feed 待驗證）', datetime('now'), datetime('now'), 'html_list', 'https://www.klcg.gov.tw/tw/klcg/home.aspx', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_hsinchu_city', '新竹市政府－新聞', 'https://www.hccg.gov.tw', '政府資料開放授權條款-第1版', 1, '新竹市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.hccg.gov.tw/ch/home.jsp?id=15&parentpath=0,1', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_hsinchu_county', '新竹縣政府－新聞', 'https://www.hsinchu.gov.tw', '政府資料開放授權條款-第1版', 1, '新竹縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.hsinchu.gov.tw/News.aspx?n=302&sms=9410', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_miaoli', '苗栗縣政府－新聞', 'https://www.miaoli.gov.tw', '政府資料開放授權條款-第1版', 1, '苗栗縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.miaoli.gov.tw/news/', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_changhua', '彰化縣政府－新聞', 'https://www.chcg.gov.tw', '政府資料開放授權條款-第1版', 1, '彰化縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.chcg.gov.tw/ch/home.jsp?id=19&parentpath=0,1', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_nantou', '南投縣政府－新聞', 'https://www.nantou.gov.tw', '政府資料開放授權條款-第1版', 1, '南投縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.nantou.gov.tw/big5/News.asp?area=1&catid=1', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_yunlin', '雲林縣政府－新聞', 'https://www.yunlin.gov.tw', '政府資料開放授權條款-第1版', 1, '雲林縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.yunlin.gov.tw/News.aspx?n=801&sms=9407', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_chiayi_city', '嘉義市政府－新聞', 'https://www.chiayi.gov.tw', '政府資料開放授權條款-第1版', 1, '嘉義市新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.chiayi.gov.tw/News.aspx?n=201&sms=8980', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_chiayi_county', '嘉義縣政府－新聞', 'https://www.cyhg.gov.tw', '政府資料開放授權條款-第1版', 1, '嘉義縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.cyhg.gov.tw/News.aspx?n=98&sms=8912', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_pingtung', '屏東縣政府－新聞', 'https://www.pthg.gov.tw', '政府資料開放授權條款-第1版', 1, '屏東縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.pthg.gov.tw/News.aspx?n=101&sms=9031', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_yilan', '宜蘭縣政府－新聞', 'https://www.e-land.gov.tw', '政府資料開放授權條款-第1版', 1, '宜蘭縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.e-land.gov.tw/News.aspx?n=783&sms=9826', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_hualien', '花蓮縣政府－新聞', 'https://www.hl.gov.tw', '政府資料開放授權條款-第1版', 1, '花蓮縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.hl.gov.tw/News.aspx?n=107&sms=9081', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_taitung', '台東縣政府－新聞', 'https://www.taitung.gov.tw', '政府資料開放授權條款-第1版', 1, '台東縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.taitung.gov.tw/News.aspx?n=6511&sms=11075', 120, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_penghu', '澎湖縣政府－新聞', 'https://www.penghu.gov.tw', '政府資料開放授權條款-第1版', 1, '澎湖縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.penghu.gov.tw/ch/home.jsp?id=10049', 180, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_kinmen', '金門縣政府－新聞', 'https://www.kinmen.gov.tw', '政府資料開放授權條款-第1版', 1, '金門縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.kinmen.gov.tw/News.aspx?n=10002&sms=10017', 180, '社會', 'ogdl', NULL, 1, 3, 'local'),
('src_city_lienchiang', '連江縣政府－新聞', 'https://www.matsu.gov.tw', '政府資料開放授權條款-第1版', 1, '連江縣新聞 HTML', datetime('now'), datetime('now'), 'html_list', 'https://www.matsu.gov.tw/News.aspx?n=16&sms=9075', 180, '社會', 'ogdl', NULL, 1, 3, 'local');

-- Sector reference feeds: headline / event matching only (no full-text republish)
INSERT OR IGNORE INTO sources (
  id, name, url, license, enabled, notes, created_at, updated_at,
  kind, feed_url, poll_minutes, category_hint, reuse_policy, next_poll_at, max_concurrency, retry_max, sector
) VALUES
('src_cna_politics', '中央社政治（事件比對）', 'https://www.cna.com.tw', '僅標題事件比對，禁止全文轉載', 1, 'CNA politics RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://feeds.feedburner.com/rsscna/politics', 45, '社會', 'headline_only', NULL, 1, 3, 'gov'),
('src_cna_finance', '中央社財經（事件比對）', 'https://www.cna.com.tw', '僅標題事件比對，禁止全文轉載', 1, 'CNA finance RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://feeds.feedburner.com/rsscna/finance', 45, '生活', 'headline_only', NULL, 1, 3, 'finance'),
('src_cna_tech', '中央社科技（事件比對）', 'https://www.cna.com.tw', '僅標題事件比對，禁止全文轉載', 1, 'CNA technology RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://feeds.feedburner.com/rsscna/technology', 45, '科技', 'headline_only', NULL, 1, 3, 'tech'),
('src_cna_sport', '中央社運動（事件比對）', 'https://www.cna.com.tw', '僅標題事件比對，禁止全文轉載', 1, 'CNA sport RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://feeds.feedburner.com/rsscna/sport', 60, '體育', 'headline_only', NULL, 1, 3, 'sports'),
('src_cna_life', '中央社生活（事件比對）', 'https://www.cna.com.tw', '僅標題事件比對，禁止全文轉載', 1, 'CNA life RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://feeds.feedburner.com/rsscna/life', 60, '娛樂', 'headline_only', NULL, 1, 3, 'entertainment'),
('src_technews', '科技新報（事件比對）', 'https://technews.tw', '僅標題事件比對，禁止全文轉載', 1, 'TechNews RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://technews.tw/feed/', 60, '科技', 'headline_only', NULL, 1, 3, 'tech'),
('src_taipeitimes', 'Taipei Times（事件比對）', 'https://www.taipeitimes.com', '僅標題事件比對，禁止全文轉載', 1, 'Taipei Times RSS – reference only', datetime('now'), datetime('now'), 'rss', 'https://www.taipeitimes.com/xml/index.rss', 60, '社會', 'headline_only', NULL, 1, 3, 'gov');
