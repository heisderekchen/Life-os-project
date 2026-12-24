SELECT CASE WHEN
    (SELECT group_concat(name) FROM pragma_table_info('daily_operations_source')) = 'id,captured_at,payload'
    AND (SELECT group_concat(name) FROM pragma_table_info('daily_operations_drafts')) = 'business_date,revision,plan,updated_at'
    AND (SELECT pk FROM pragma_table_info('daily_operations_source') WHERE name='id') = 1
    AND (SELECT pk FROM pragma_table_info('daily_operations_drafts') WHERE name='business_date') = 1
THEN 1 ELSE json_extract('DAILY_OPERATIONS_SCHEMA_INCOMPLETE', '$') END;
