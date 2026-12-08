-- Disable unreachable / blocked feeds discovered during acceptance probing.
UPDATE sources SET enabled = 0,
  notes = COALESCE(notes, '') || ' [disabled: feed unreachable/blocked during acceptance]',
  updated_at = datetime('now')
WHERE id IN (
  'src_cwa_typhoon',
  'src_cwa_eq2',
  'src_cwa_eq',
  'src_motc_html',
  'src_motc_news',
  'src_moe',
  'src_moea',
  'src_ncc',
  'src_tra',
  'src_thsrc',
  'src_city_taipei',
  'src_taipei',
  'src_city_newtaipei',
  'src_city_kaohsiung',
  'src_city_keelung',
  'src_city_hsinchu_city',
  'src_city_hsinchu_county',
  'src_city_miaoli',
  'src_city_changhua',
  'src_city_yunlin',
  'src_city_chiayi_county',
  'src_city_pingtung',
  'src_city_hualien',
  'src_city_taitung',
  'src_city_penghu',
  'src_city_lienchiang',
  'src_city_taoyuan'
);

-- Keep verified working sources enabled with tuned cadence.
UPDATE sources SET enabled = 1, next_poll_at = NULL, fail_count = 0, last_error = NULL, updated_at = datetime('now')
WHERE id IN (
  'src_cwa_warn',
  'src_ey_news',
  'src_twse_news',
  'src_pts',
  'src_rti',
  'src_mofa',
  'src_moi',
  'src_fda',
  'src_cdc',
  'src_city_tainan',
  'src_city_taichung',
  'src_city_chiayi_city',
  'src_city_yilan',
  'src_city_kinmen',
  'src_city_nantou',
  'src_cna_politics',
  'src_cna_finance',
  'src_cna_tech',
  'src_cna_sport',
  'src_cna_life',
  'src_technews',
  'src_taipeitimes'
);

-- Taipei: use homepage HTML list as softer collector (RSS 404).
UPDATE sources SET
  enabled = 1,
  kind = 'html_list',
  feed_url = 'https://www.gov.taipei/',
  poll_minutes = 90,
  reuse_policy = 'ogdl',
  sector = 'local',
  next_poll_at = NULL,
  fail_count = 0,
  last_error = NULL,
  notes = '北市府首頁新聞連結採集（RSS 失效後改 HTML）',
  updated_at = datetime('now')
WHERE id = 'src_city_taipei';

UPDATE sources SET
  enabled = 1,
  kind = 'html_list',
  feed_url = 'https://www.ntpc.gov.tw/',
  poll_minutes = 90,
  reuse_policy = 'ogdl',
  sector = 'local',
  next_poll_at = NULL,
  fail_count = 0,
  notes = '新北市首頁新聞連結採集',
  updated_at = datetime('now')
WHERE id = 'src_city_newtaipei';
