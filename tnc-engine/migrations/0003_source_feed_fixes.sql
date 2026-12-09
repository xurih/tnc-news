UPDATE sources SET enabled = 0,
  notes = COALESCE(notes, '') || ' [feed unreachable on initial rollout]'
WHERE id IN ('src_cwa_eq', 'src_motc_news', 'src_npa_news', 'src_taipei')
  AND enabled = 1;

UPDATE sources SET feed_url = 'https://www.twse.com.tw/news/newsList', kind = 'twse'
WHERE id = 'src_twse_news';

UPDATE sources SET feed_url = 'https://www.ey.gov.tw/Page/RSS/48B33CEBCD022496', enabled = 1
WHERE id = 'src_ey_news';
