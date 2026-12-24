SELECT CASE WHEN
    (SELECT group_concat(name) FROM pragma_table_info('promotion_schedule_agent'))='id,seen_ms'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_schedule_runs'))=
        'business_date,channel,start_ms,end_ms,initial_fen,request_id'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_schedule_runs') WHERE pk>0)=
        'business_date,channel,start_ms'
THEN 1 ELSE json_extract('PROMOTION_SCHEDULE_SCHEMA_INCOMPLETE','$') END;
