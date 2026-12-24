SELECT CASE WHEN
    (SELECT group_concat(name) FROM pragma_table_info('promotion_execution'))=
        'request_id,attempt,platform_fen,outcome,reason,received_ms,resolved_ms'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_execution') WHERE pk>0)='request_id'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_device'))=
        'id,pulse_ms,page_state,fast_locked,standard_locked,pending'
    AND (SELECT group_concat(name) FROM pragma_table_info('promotion_device') WHERE pk>0)='id'
THEN 1 ELSE json_extract('PROMOTION_EXECUTION_SCHEMA_INCOMPLETE','$') END;
