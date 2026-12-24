SELECT CASE WHEN
    (SELECT group_concat(name) FROM pragma_table_info('promotion_control_agent')) = 'id,seen_ms'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_commands')) =
        'request_id,business_date,channel,target,captured_ms,actor,revision,requested_ms,claimed_ms,completed_ms,state'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_commands') WHERE pk>0)='request_id'
    AND EXISTS (SELECT 1 FROM pragma_index_list('promotion_commands') WHERE name='idx_promotion_commands_day')
THEN 1 ELSE json_extract('PROMOTION_CONTROL_SCHEMA_INCOMPLETE', '$') END;
