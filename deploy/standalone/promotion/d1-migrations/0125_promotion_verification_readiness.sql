SELECT CASE WHEN
    (SELECT group_concat(name) FROM pragma_table_info('promotion_verification')) = 'id,business_date,request_id,requested_ms,trigger_kind,last_poll_ms,state'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_verification') WHERE pk > 0) = 'id'
THEN 1 ELSE json_extract('PROMOTION_VERIFICATION_SCHEMA_INCOMPLETE', '$') END;
